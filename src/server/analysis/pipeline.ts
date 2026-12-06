import "server-only";
import type { Pool } from "pg";
import { z } from "zod";
import { getPool } from "../db";
import { getEnv } from "../env";
import type { AiDeps, Embedder, Llm, Usage } from "../ai/types";
import { buildWindows } from "./windows";

export type Depth = "index" | "full";
const vec = (v: number[]) => `[${v.join(",")}]`;
const EMBED_BATCH = 64;
const EXTRACT_BATCH_CHARS = 9000;
const EVENT_DUP_DISTANCE = 0.08;

type Ctx = { pool: Pool; userId: string; conversationId: string };

async function setState(c: Ctx, patch: { status?: string; progress?: unknown; error?: string | null; depth?: Depth }) {
  await c.pool.query(
    `insert into analysis_state (conversation_id, user_id, status, progress, error, depth)
     values ($1, $2, coalesce($3, 'running'), $4, $5, $6)
     on conflict (conversation_id) do update set
       status = coalesce($3, analysis_state.status),
       progress = $4,
       error = $5,
       depth = case when $6::text is null or analysis_state.depth = 'full' then analysis_state.depth else $6 end,
       last_run_at = case when $3 in ('completed', 'failed') then now() else analysis_state.last_run_at end,
       updated_at = now()`,
    [c.conversationId, c.userId, patch.status ?? null, patch.progress === undefined ? null : JSON.stringify(patch.progress), patch.error ?? null, patch.depth ?? null],
  );
}

async function logUsage(c: Ctx, p: { provider: string; model: string; kind: string; keySource: string; usage: Usage; priceIn?: number; priceOut?: number }) {
  const cost =
    p.priceIn !== undefined || p.priceOut !== undefined
      ? ((p.usage.inputTokens * (p.priceIn ?? 0)) + (p.usage.outputTokens * (p.priceOut ?? 0))) / 1_000_000
      : null;
  await c.pool.query(
    "insert into usage_log (user_id, provider, model, kind, key_source, input_tokens, output_tokens, cost_usd) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    [c.userId, p.provider, p.model, p.kind, p.keySource, p.usage.inputTokens, p.usage.outputTokens, cost],
  );
}

// ---------------------------------------------------------------- phase 1: windows

async function buildNewWindows(c: Ctx): Promise<number> {
  const env = getEnv();
  const conv = await c.pool.query("select display_name from conversations where id = $1 and user_id = $2", [c.conversationId, c.userId]);
  if (!conv.rows[0]) throw new Error("Conversation not found");
  const state = await c.pool.query("select watermark_message_id, backlog_message_ids from analysis_state where conversation_id = $1", [c.conversationId]);
  const watermark = Number(state.rows[0]?.watermark_message_id ?? 0);
  // Messages merged in from another chat with ids below the watermark (see data/merge.ts).
  const backlog: string[] = state.rows[0]?.backlog_message_ids ?? [];

  const rows = await c.pool.query(
    `select id, sent_at_ms, sender_is_me, body from messages
     where user_id = $1 and conversation_id = $2 and (id > $3 or id = any($4::bigint[])) order by sent_at_ms, id`,
    [c.userId, c.conversationId, watermark, backlog],
  );
  if (rows.rows.length === 0) return 0;
  const newMark = rows.rows.reduce((mx, r) => Math.max(mx, Number(r.id)), watermark);

  const wins = buildWindows(
    rows.rows.filter((r) => r.body).map((r) => ({ id: Number(r.id), sentAtMs: Number(r.sent_at_ms), senderIsMe: r.sender_is_me, body: r.body })),
    { partner: conv.rows[0].display_name, gapMs: env.SEMANTIC_GAP_SECONDS * 1000, maxChars: env.WINDOW_MAX_CHARS },
  );

  const client = await c.pool.connect();
  try {
    await client.query("begin");
    for (let i = 0; i < wins.length; i += 400) {
      const chunk = wins.slice(i, i + 400);
      const params: unknown[] = [];
      const values = chunk.map((w, j) => {
        params.push(c.userId, c.conversationId, w.messageIds, w.startMs, w.endMs, w.text, w.text.length);
        const o = j * 7;
        return `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7})`;
      });
      await client.query(`insert into windows (user_id, conversation_id, message_ids, start_ms, end_ms, text, chars) values ${values.join(",")}`, params);
    }
    await client.query("update analysis_state set watermark_message_id = $2, backlog_message_ids = '{}', updated_at = now() where conversation_id = $1", [c.conversationId, newMark]);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  return wins.length;
}

/** Absolute progress for a phase: every passage of the chat is the total, already-finished ones count as done. */
export async function phaseCounts(pool: Pool, conversationId: string, phase: "embedding" | "extracting"): Promise<{ total: number; done: number }> {
  const col = phase === "embedding" ? "embedding" : "extracted_at";
  const r = await pool.query(`select count(*) n, count(${col}) d from windows where conversation_id = $1`, [conversationId]);
  return { total: Number(r.rows[0].n), done: Number(r.rows[0].d) };
}

// ---------------------------------------------------------------- phase 2: embeddings

async function embedPending(c: Ctx, embedder: Embedder) {
  // Progress is absolute (all passages of the chat), so a resumed run continues the same bar instead of restarting it.
  const { total, done: already } = await phaseCounts(c.pool, c.conversationId, "embedding");
  let done = already;
  for (;;) {
    const batch = await c.pool.query("select id, text from windows where conversation_id = $1 and embedding is null order by id limit $2", [c.conversationId, EMBED_BATCH]);
    if (batch.rows.length === 0) break;
    const { vectors, usage } = await embedder.embed(batch.rows.map((r) => r.text));
    await c.pool.query(
      `update windows w set embedding = v.e::vector, embed_model = $3
       from (select unnest($1::bigint[]) id, unnest($2::text[]) e) v where w.id = v.id and w.user_id = $4`,
      [batch.rows.map((r) => r.id), vectors.map(vec), embedder.model, c.userId],
    );
    await logUsage(c, { provider: embedder.provider, model: embedder.model, kind: "embed", keySource: embedder.keySource, usage, priceIn: getEnv().EMBED_PRICE_PER_M });
    done = (await phaseCounts(c.pool, c.conversationId, "embedding")).done;
    await setState(c, { progress: { phase: "embedding", done, total, label: `Embedding ${done} of ${total} passages` } });
  }
}

// ---------------------------------------------------------------- phase 3: extraction

const extractionSchema = z.object({
  events: z.array(z.object({ title: z.string().min(1), summary: z.string().min(1), date: z.string().optional().nullable(), windows: z.array(z.number().int()).default([]) })).default([]),
  entities: z.array(z.object({ kind: z.string().min(1), name: z.string().min(1), attributes: z.record(z.string(), z.unknown()).default({}), windows: z.array(z.number().int()).default([]) })).default([]),
});

const EXTRACT_SYSTEM = `You read excerpts of a private one-to-one chat between "Me" and another person and extract structured memory.
Return JSON: {"events":[{"title","summary","date","windows":[n]}],"entities":[{"kind","name","attributes":{},"windows":[n]}]}.
- events: notable things that happened or were planned (trips, fights, plans, milestones, decisions). Skip small talk. "date" is YYYY-MM-DD when the excerpt makes it clear, else null.
- entities: people, places, pets, jobs, hobbies, recurring topics. "kind" is one of person, place, pet, work, hobby, topic, other. Put useful facts in "attributes" as short strings.
- "windows" lists the excerpt numbers (#n) that support the item.
Only use what the excerpts say. If nothing notable, return {"events":[],"entities":[]}.`;

const uniq = (a: number[]) => [...new Set(a)];

async function extractPending(c: Ctx, embedder: Embedder, llm: Llm): Promise<{ events: number; entities: number; skipped: number }> {
  const { total, done: already } = await phaseCounts(c.pool, c.conversationId, "extracting");
  let done = already;
  let events = 0, entities = 0, skipped = 0;
  const env = getEnv();

  for (;;) {
    const pending = await c.pool.query(
      "select id, message_ids, start_ms, text from windows where conversation_id = $1 and extracted_at is null order by start_ms, id limit 60",
      [c.conversationId],
    );
    if (pending.rows.length === 0) break;
    // take windows until the batch is full
    const batch: typeof pending.rows = [];
    let size = 0;
    for (const r of pending.rows) {
      if (batch.length > 0 && size + r.text.length > EXTRACT_BATCH_CHARS) break;
      batch.push(r);
      size += r.text.length;
    }
    const prompt = batch.map((r, i) => `#${i + 1}\n${r.text}`).join("\n\n");

    let parsed: z.infer<typeof extractionSchema> | null = null;
    for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
      try {
        const res = await llm.completeJson(EXTRACT_SYSTEM, prompt);
        await logUsage(c, { provider: llm.provider, model: llm.model, kind: "extract", keySource: llm.keySource, usage: res.usage, priceIn: env.LLM_PRICE_IN_PER_M, priceOut: env.LLM_PRICE_OUT_PER_M });
        parsed = extractionSchema.parse(res.json);
      } catch (e) {
        // Provider/network errors are already retried inside; only a bad reply shape is retried here.
        if (!(e instanceof z.ZodError) && !(e instanceof Error && e.message.includes("valid JSON"))) throw e;
      }
    }

    if (parsed) {
      const idsFor = (ws: number[]) => uniq(ws.flatMap((n) => (batch[n - 1] ? batch[n - 1].message_ids.map(Number) : []))).slice(0, 60);
      for (const en of parsed.entities.slice(0, 40)) {
        const r = await c.pool.query(
          `insert into entities (user_id, conversation_id, kind, name, attributes, source_message_ids) values ($1,$2,$3,$4,$5,$6)
           on conflict (conversation_id, kind, lower(name)) do update set
             attributes = entities.attributes || excluded.attributes,
             source_message_ids = (select coalesce(array_agg(x), '{}') from (select distinct x from unnest(entities.source_message_ids || excluded.source_message_ids) x limit 100) s)`,
          [c.userId, c.conversationId, en.kind.toLowerCase().slice(0, 40), en.name.slice(0, 200), JSON.stringify(en.attributes), idsFor(en.windows)],
        );
        entities += r.rowCount ?? 0;
      }
      const evs = parsed.events.slice(0, 30);
      if (evs.length) {
        const { vectors, usage } = await embedder.embed(evs.map((e) => `${e.title}. ${e.summary}`));
        await logUsage(c, { provider: embedder.provider, model: embedder.model, kind: "embed", keySource: embedder.keySource, usage, priceIn: env.EMBED_PRICE_PER_M });
        for (const [i, ev] of evs.entries()) {
          const dup = await c.pool.query("select 1 from events where conversation_id = $1 and embedding <=> $2::vector < $3 limit 1", [c.conversationId, vec(vectors[i]), EVENT_DUP_DISTANCE]);
          if (dup.rows.length) continue;
          const when = ev.date && /^\d{4}-\d{2}-\d{2}$/.test(ev.date) ? ev.date : null;
          await c.pool.query(
            "insert into events (user_id, conversation_id, occurred_at, title, summary, source_message_ids, embedding) values ($1,$2,$3,$4,$5,$6,$7::vector)",
            [c.userId, c.conversationId, when ?? new Date(Number(batch[0].start_ms)).toISOString(), ev.title.slice(0, 300), ev.summary.slice(0, 2000), idsFor(ev.windows), vec(vectors[i])],
          );
          events++;
        }
      }
    } else skipped += batch.length;

    await c.pool.query("update windows set extracted_at = now() where id = any($1::bigint[]) and user_id = $2", [batch.map((r) => r.id), c.userId]);
    done = (await phaseCounts(c.pool, c.conversationId, "extracting")).done;
    await setState(c, { progress: { phase: "extracting", done, total, label: `Reading ${done} of ${total} passages` } });
  }
  return { events, entities, skipped };
}

// ---------------------------------------------------------------- phase 4: dossier

const DOSSIER_SYSTEM = `You maintain a private dossier about a one-to-one chat between "Me" and another person.
Given the current dossier (may be empty) and newly extracted events and entities, return the updated dossier as JSON:
{"summary": string (2-4 sentences), "relationship": string, "people": [{"name","notes"}], "recurring_topics": [string], "timeline": [{"date","title"}] (at most 25 most important, oldest first)}.
Keep existing facts unless contradicted. Do not invent anything.`;

async function updateDossier(c: Ctx, llm: Llm) {
  const prev = await c.pool.query("select global_model from dossiers where conversation_id = $1", [c.conversationId]);
  const ev = await c.pool.query("select occurred_at, title, summary from events where conversation_id = $1 order by occurred_at desc nulls last limit 60", [c.conversationId]);
  const en = await c.pool.query("select kind, name, attributes from entities where conversation_id = $1 order by cardinality(source_message_ids) desc limit 80", [c.conversationId]);
  if (ev.rows.length === 0 && en.rows.length === 0) return;
  const input = JSON.stringify({ current: prev.rows[0]?.global_model ?? {}, events: ev.rows.map((e) => ({ date: e.occurred_at?.toISOString?.().slice(0, 10), title: e.title, summary: e.summary })), entities: en.rows });
  const res = await llm.completeJson(DOSSIER_SYSTEM, input.slice(0, 40_000));
  await logUsage(c, { provider: llm.provider, model: llm.model, kind: "dossier", keySource: llm.keySource, usage: res.usage, priceIn: getEnv().LLM_PRICE_IN_PER_M, priceOut: getEnv().LLM_PRICE_OUT_PER_M });
  await c.pool.query(
    `insert into dossiers (conversation_id, user_id, global_model) values ($1,$2,$3)
     on conflict (conversation_id) do update set global_model = excluded.global_model, updated_at = now()`,
    [c.conversationId, c.userId, JSON.stringify(res.json)],
  );
}

// ---------------------------------------------------------------- entry point

/** Resumable: every phase picks up whatever is still pending, so a restart just continues. */
export async function runAnalysis(userId: string, conversationId: string, depth: Depth, deps: AiDeps, pool: Pool = getPool()) {
  const c: Ctx = { pool, userId, conversationId };
  if (!deps.embedder) throw new Error("No embedding provider available");
  if (depth === "full" && !deps.llm) throw new Error("No language model available");
  // One run per chat. A second worker (or a stale-job requeue) must not run the same chat concurrently: both would
  // write their own progress counter into the same row and repeat paid extraction work.
  const lock = await pool.connect();
  try {
    const got = await lock.query("select pg_try_advisory_lock(727275, hashtext($1)) ok", [conversationId]);
    if (!got.rows[0].ok) return;
    await runLocked(c, depth, deps);
  } finally {
    await lock.query("select pg_advisory_unlock(727275, hashtext($1))", [conversationId]).catch(() => undefined);
    lock.release();
  }
}

async function runLocked(c: Ctx, depth: Depth, deps: AiDeps) {
  if (!deps.embedder) throw new Error("No embedding provider available");
  try {
    await setState(c, { status: "running", depth, progress: { phase: "windows", done: 0, total: 0, label: "Preparing passages" } });
    await buildNewWindows(c);
    await embedPending(c, deps.embedder);
    if (depth === "full" && deps.llm) {
      const found = await extractPending(c, deps.embedder, deps.llm);
      if (found.events + found.entities > 0) {
        await setState(c, { progress: { phase: "dossier", done: 0, total: 1, label: "Updating the dossier" } });
        await updateDossier(c, deps.llm);
      }
    }
    // A "full" chat stays full after an index-only run, unless that run left passages without extraction.
    if (depth === "index") {
      await c.pool.query(
        "update analysis_state set depth = 'index' where conversation_id = $1 and exists (select 1 from windows where conversation_id = $1 and extracted_at is null)",
        [c.conversationId],
      );
    }
    await setState(c, { status: "completed", progress: null });
  } catch (e) {
    await setState(c, { status: "failed", progress: null, error: e instanceof Error ? e.message.slice(0, 500) : "Analysis failed" });
    throw e;
  }
}
