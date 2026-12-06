import "server-only";
import { buildDeps, chosenModels } from "./api-keys";
import { getConversation } from "./messages";
import { enqueue } from "../jobs/queue";
import { getPool } from "../db";
import type { Progress } from "../db/schema";
import type { Depth } from "../analysis/pipeline";
import type { User } from "./users";

export type AnalysisStatus = {
  status: "idle" | "queued" | "running" | "completed" | "failed";
  depth: Depth | null;
  progress: Progress | null;
  error: string | null;
  lastRunAt: Date | null;
  windows: number;
  embedded: number;
  extracted: number;
  events: number;
  entities: number;
  hasDossier: boolean;
  pendingMessages: number;
};

/** SQL: the message (column `col`) still needs windowing: above the watermark, or merged in below it ($1 = conversation id). */
const PENDING = (col: string) =>
  `(${col} > coalesce((select watermark_message_id from analysis_state where conversation_id = $1), 0)
    or ${col} = any(coalesce((select backlog_message_ids from analysis_state where conversation_id = $1), '{}')))`;

export async function getAnalysisStatus(userId: string, conversationId: string): Promise<AnalysisStatus> {
  const p = getPool();
  const [st, w, ev, en, dos, pend] = await Promise.all([
    p.query("select status, depth, progress, error, last_run_at, watermark_message_id from analysis_state where conversation_id = $1 and user_id = $2", [conversationId, userId]),
    p.query("select count(*)::int n, count(embedding)::int e, count(extracted_at)::int x from windows where conversation_id = $1 and user_id = $2", [conversationId, userId]),
    p.query("select count(*)::int n from events where conversation_id = $1 and user_id = $2", [conversationId, userId]),
    p.query("select count(*)::int n from entities where conversation_id = $1 and user_id = $2", [conversationId, userId]),
    p.query("select 1 from dossiers where conversation_id = $1 and user_id = $2", [conversationId, userId]),
    p.query(
      `select count(*)::int n from messages m where m.conversation_id = $1 and m.user_id = $2 and m.body is not null and m.body <> ''
         and ${PENDING("m.id")}`,
      [conversationId, userId],
    ),
  ]);
  const s = st.rows[0];
  return {
    status: s?.status ?? "idle",
    depth: s?.depth ?? null,
    progress: s?.progress ?? null,
    error: s?.error ?? null,
    lastRunAt: s?.last_run_at ?? null,
    windows: w.rows[0].n,
    embedded: w.rows[0].e,
    extracted: w.rows[0].x,
    events: ev.rows[0].n,
    entities: en.rows[0].n,
    hasDossier: dos.rows.length > 0,
    pendingMessages: pend.rows[0].n,
  };
}

export type Estimate = {
  newMessages: number;
  embedTokens: number;
  extractInputTokens: number;
  extractOutputTokens: number;
  embedModel: string;
  llmModel: string | null;
  llmProvider: string;
};

/** Rough token estimate (4 chars ≈ 1 token) for what a run would send to the provider. */
export async function estimate(userId: string, conversationId: string): Promise<Estimate> {
  const m = chosenModels();
  const r = await getPool().query(
    `select count(*)::int n, coalesce(sum(length(body)), 0)::bigint chars from messages
     where conversation_id = $1 and user_id = $2 and body is not null and body <> ''
       and ${PENDING("id")}`,
    [conversationId, userId],
  );
  const w = await getPool().query("select coalesce(sum(chars) filter (where embedding is null), 0)::bigint e, coalesce(sum(chars) filter (where extracted_at is null), 0)::bigint x from windows where conversation_id = $1 and user_id = $2", [conversationId, userId]);
  const newChars = Number(r.rows[0].chars) * 1.25; // line prefixes + overlap
  const embedChars = newChars + Number(w.rows[0].e);
  const extractChars = newChars + Number(w.rows[0].x);
  return {
    newMessages: r.rows[0].n,
    embedTokens: Math.round(embedChars / 4),
    extractInputTokens: Math.round(extractChars / 4 + (extractChars / 9000) * 250),
    extractOutputTokens: Math.round((extractChars / 4) * 0.12),
    embedModel: m.embedModel,
    llmModel: m.llmModel,
    llmProvider: m.llmProvider,
  };
}

/** Validates keys/model up front (so errors show in the UI, not in a failed job), then queues the run. */
export async function startAnalysis(user: User, conversationId: string, depth: Depth) {
  if (!(await getConversation(user.id, conversationId))) throw new Error("Conversation not found");
  await buildDeps(user, { embed: true, llm: depth === "full" });
  const q = await getPool().query(
    `insert into analysis_state (conversation_id, user_id, status, depth, error, progress) values ($1, $2, 'queued', $3, null, null)
     on conflict (conversation_id) do update set status = 'queued', error = null, progress = null, updated_at = now(),
       depth = case when analysis_state.depth = 'full' then 'full' else $3 end -- never downgraded here; see runLocked
     where analysis_state.status not in ('queued', 'running')
     returning 1`,
    [conversationId, user.id, depth],
  );
  if (q.rows.length === 0) throw new Error("An analysis is already running for this conversation");
  await enqueue(user.id, "analysis.run", { conversationId, depth });
}
