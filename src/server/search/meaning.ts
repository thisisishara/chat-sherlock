import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "../db";
import type { Embedder, Usage } from "../ai/types";
import { semanticSearch } from "../data/messages";
import { hydrate, type Filters, type MessageHit } from "./keyword";

const PASSAGES = 12;
const MAX_LINES = 320;
const BATCH = 128;

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i], 0);

/**
 * Meaning search that returns individual messages. The stored embeddings are per passage, so we take the closest
 * passages, embed their lines (a few thousand tokens, one request) and rank the lines against the query.
 * This sends the query and the text of those passages to the embedding provider.
 */
export async function meaningSearch(
  userId: string,
  query: string,
  embedder: Embedder,
  f: Filters = {},
  limit = 40,
): Promise<{ hits: MessageHit[]; usage: Usage; passages: number }> {
  const usage: Usage = { inputTokens: 0, outputTokens: 0 };
  const q = await embedder.embed([query.slice(0, 2000)]);
  usage.inputTokens += q.usage.inputTokens;
  const qv = q.vectors[0];

  let wins = await semanticSearch(userId, qv, { conversationId: f.conversationId, limit: PASSAGES + 8 });
  if (f.fromMs !== undefined) wins = wins.filter((w) => w.endMs >= f.fromMs!);
  if (f.toMs !== undefined) wins = wins.filter((w) => w.startMs < f.toMs!);
  wins = wins.slice(0, PASSAGES);
  const ids = [...new Set(wins.flatMap((w) => w.messageIds))].slice(0, MAX_LINES * 2);
  if (ids.length === 0) return { hits: [], usage, passages: 0 };

  const conds = [sql`m.user_id = ${userId}`, sql`m.id = ANY(${sql.raw(`ARRAY[${ids.map((n) => Math.trunc(n)).join(",")}]::bigint[]`)})`, sql`btrim(m.body) <> ''`];
  if (f.who) conds.push(sql`m.sender_is_me = ${f.who === "me"}`);
  if (f.fromMs !== undefined) conds.push(sql`m.sent_at_ms >= ${f.fromMs}`);
  if (f.toMs !== undefined) conds.push(sql`m.sent_at_ms < ${f.toMs}`);
  const rows = (await getDb().execute(sql`SELECT m.id, m.body FROM messages m WHERE ${sql.join(conds, sql` AND `)} LIMIT ${MAX_LINES}`)).rows;
  if (rows.length === 0) return { hits: [], usage, passages: wins.length };

  const sims: { id: number; sim: number }[] = [];
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH);
    const e = await embedder.embed(chunk.map((r) => String(r.body).slice(0, 400)));
    usage.inputTokens += e.usage.inputTokens;
    chunk.forEach((r, j) => sims.push({ id: Number(r.id), sim: dot(qv, e.vectors[j]) }));
  }
  sims.sort((a, b) => b.sim - a.sim);
  const top = sims.slice(0, limit);
  return { hits: await hydrate(userId, top.map((t) => t.id), top.map((t) => t.sim)), usage, passages: wins.length };
}
