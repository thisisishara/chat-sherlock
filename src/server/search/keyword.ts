import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "../db";

export type Filters = { conversationId?: string; who?: "me" | "them"; fromMs?: number; toMs?: number };

export type KeywordQuery = {
  terms: string[];
  exclude?: string[];
  /** all: every term must appear (default). any: at least one; more matching terms rank higher. */
  mode?: "all" | "any";
  /** Tolerate typos (trigram word similarity) instead of requiring the exact letters. */
  fuzzy?: boolean;
};

export type MessageHit = {
  id: number;
  conversationId: string;
  conversationName: string;
  sentAtMs: number;
  senderIsMe: boolean;
  kind: string;
  body: string;
  prev: string | null;
  next: string | null;
  score: number;
};

const MAX_COUNT = 10_000;

// Terms are normalised in SQL (lower + unaccent) exactly like messages.body_norm, so both sides always agree.
const norm = (t: string) => sql`lower(f_unaccent(${t}))`;
const likeOf = (t: string) => sql`('%' || f_like_escape(${norm(t)}) || '%')`;
const wordRe = (t: string, end: boolean) => sql`('\\m' || f_regex_escape(${norm(t)})${end ? sql` || '\\M'` : sql``})`;

function where(userId: string, q: KeywordQuery, f: Filters): SQL {
  const parts: SQL[] = [sql`m.user_id = ${userId}`, sql`m.body IS NOT NULL`];
  if (f.conversationId) parts.push(sql`m.conversation_id = ${f.conversationId}`);
  if (f.who) parts.push(sql`m.sender_is_me = ${f.who === "me"}`);
  if (f.fromMs !== undefined) parts.push(sql`m.sent_at_ms >= ${f.fromMs}`);
  if (f.toMs !== undefined) parts.push(sql`m.sent_at_ms < ${f.toMs}`);
  const match = q.terms.map((t) => (q.fuzzy ? sql`${norm(t)} <% m.body_norm` : sql`m.body_norm LIKE ${likeOf(t)}`));
  if (match.length) parts.push(q.mode === "any" ? sql`(${sql.join(match, sql` OR `)})` : sql.join(match, sql` AND `));
  for (const t of q.exclude ?? []) parts.push(sql`m.body_norm NOT LIKE ${likeOf(t)}`);
  return sql.join(parts, sql` AND `);
}

/** Whole word 3 > start of a word 2 > inside a word 1, summed over the terms (plus a bonus per distinct term matched). */
function score(q: KeywordQuery): SQL {
  if (q.fuzzy) return sql`(${sql.join(q.terms.map((t) => sql`word_similarity(${norm(t)}, m.body_norm)`), sql` + `)})::float8`;
  const per = q.terms.map(
    (t) => sql`(CASE WHEN m.body_norm ~ ${wordRe(t, true)} THEN 3 WHEN m.body_norm ~ ${wordRe(t, false)} THEN 2 WHEN m.body_norm LIKE ${likeOf(t)} THEN 1 ELSE 0 END${
      q.mode === "any" ? sql` + (CASE WHEN m.body_norm LIKE ${likeOf(t)} THEN 4 ELSE 0 END)` : sql``
    })`,
  );
  return per.length ? sql`(${sql.join(per, sql` + `)})::float8` : sql`0::float8`;
}

export async function keywordSearch(
  userId: string,
  q: KeywordQuery,
  f: Filters = {},
  page: { limit?: number; offset?: number; order?: "relevance" | "oldest" | "newest" } = {},
): Promise<{ hits: MessageHit[]; total: number; totalCapped: boolean }> {
  // Fuzzy matching on very short words would match almost everything.
  if (q.fuzzy) q = { ...q, terms: q.terms.filter((t) => t.length >= 4) };
  if (q.terms.length === 0) return { hits: [], total: 0, totalCapped: false };
  const limit = Math.min(page.limit ?? 25, 200);
  const offset = page.offset ?? 0;
  const w = where(userId, q, f);
  const query = q;
  // Outer and inner ordering share one definition: relevance (default), or purely chronological.
  const inner = page.order === "oldest" ? sql`m.sent_at_ms ASC, m.id ASC` : page.order === "newest" ? sql`m.sent_at_ms DESC, m.id DESC` : sql`score DESC, m.sent_at_ms DESC, m.id DESC`;
  const outer = page.order === "oldest" ? sql`h.sent_at_ms ASC, h.id ASC` : page.order === "newest" ? sql`h.sent_at_ms DESC, h.id DESC` : sql`h.score DESC, h.sent_at_ms DESC, h.id DESC`;
  const run = async (db: Pick<ReturnType<typeof getDb>, "execute">) => {
  const rows = await db.execute(sql`
    WITH hits AS (
      SELECT m.id, m.conversation_id, m.sent_at_ms, m.sender_is_me, m.kind, m.body, ${score(query)} AS score
      FROM messages m WHERE ${w}
      ORDER BY ${inner}
      LIMIT ${limit} OFFSET ${offset}
    )
    SELECT h.*, c.display_name, p.body AS prev_body, n.body AS next_body
    FROM hits h
    JOIN conversations c ON c.id = h.conversation_id AND c.user_id = ${userId}
    LEFT JOIN LATERAL (SELECT x.body FROM messages x WHERE x.conversation_id = h.conversation_id AND x.user_id = ${userId}
      AND (x.sent_at_ms, x.id) < (h.sent_at_ms, h.id) ORDER BY x.sent_at_ms DESC, x.id DESC LIMIT 1) p ON true
    LEFT JOIN LATERAL (SELECT x.body FROM messages x WHERE x.conversation_id = h.conversation_id AND x.user_id = ${userId}
      AND (x.sent_at_ms, x.id) > (h.sent_at_ms, h.id) ORDER BY x.sent_at_ms, x.id LIMIT 1) n ON true
    ORDER BY ${outer}`);

  const cnt = await db.execute(sql`SELECT count(*)::int AS n FROM (SELECT 1 FROM messages m WHERE ${w} LIMIT ${MAX_COUNT + 1}) x`);
  const total = Number(cnt.rows[0]?.n ?? 0);
  return { rows, total };
  };

  // "hikng" vs "hiking" scores ~0.44 on word similarity; the default threshold (0.6) would miss it.
  const { rows, total } = q.fuzzy
    ? await getDb().transaction(async (tx) => {
        await tx.execute(sql`SELECT set_config('pg_trgm.word_similarity_threshold', '0.4', true)`);
        return run(tx);
      })
    : await run(getDb());

  return {
    hits: rows.rows.map((r) => ({
      id: Number(r.id),
      conversationId: String(r.conversation_id),
      conversationName: String(r.display_name),
      sentAtMs: Number(r.sent_at_ms),
      senderIsMe: Boolean(r.sender_is_me),
      kind: String(r.kind),
      body: String(r.body),
      prev: (r.prev_body as string | null) ?? null,
      next: (r.next_body as string | null) ?? null,
      score: Number(r.score),
    })),
    total: Math.min(total, MAX_COUNT),
    totalCapped: total > MAX_COUNT,
  };
}

/** Loads messages by id with their neighbours, keeping the order of `ids` and attaching `scores[i]`. */
export async function hydrate(userId: string, ids: number[], scores: number[]): Promise<MessageHit[]> {
  if (ids.length === 0) return [];
  const safe = ids.map((n) => Math.trunc(Number(n))).filter(Number.isSafeInteger);
  const rows = await getDb().execute(sql`
    SELECT m.id, m.conversation_id, m.sent_at_ms, m.sender_is_me, m.kind, m.body, c.display_name, p.body AS prev_body, n.body AS next_body
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id AND c.user_id = ${userId}
    LEFT JOIN LATERAL (SELECT x.body FROM messages x WHERE x.conversation_id = m.conversation_id AND x.user_id = ${userId}
      AND (x.sent_at_ms, x.id) < (m.sent_at_ms, m.id) ORDER BY x.sent_at_ms DESC, x.id DESC LIMIT 1) p ON true
    LEFT JOIN LATERAL (SELECT x.body FROM messages x WHERE x.conversation_id = m.conversation_id AND x.user_id = ${userId}
      AND (x.sent_at_ms, x.id) > (m.sent_at_ms, m.id) ORDER BY x.sent_at_ms, x.id LIMIT 1) n ON true
    WHERE m.user_id = ${userId} AND m.id = ANY(${sql.raw(`ARRAY[${safe.join(",")}]::bigint[]`)})`);
  const byId = new Map(rows.rows.map((r) => [Number(r.id), r]));
  const out: MessageHit[] = [];
  ids.forEach((id, i) => {
    const r = byId.get(id);
    if (!r) return;
    out.push({
      id,
      conversationId: String(r.conversation_id),
      conversationName: String(r.display_name),
      sentAtMs: Number(r.sent_at_ms),
      senderIsMe: Boolean(r.sender_is_me),
      kind: String(r.kind),
      body: String(r.body ?? ""),
      prev: (r.prev_body as string | null) ?? null,
      next: (r.next_body as string | null) ?? null,
      score: scores[i],
    });
  });
  return out;
}
