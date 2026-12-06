import "server-only";
import { randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { getDb, getPool } from "../db";
import type { AiDeps, ToolDef, Usage } from "../ai/types";
import { keywordSearch, type Filters } from "../search/keyword";
import { meaningSearch } from "../search/meaning";
import { parseQuery } from "../search/parse";
import { chunkMessages, type FmtMessage } from "./format";
import type { Scope } from "./types";

/** A message the agent has read: the only ones it may cite. */
export type Seen = { id: number; conversationId: string; conversationName: string; sentAtMs: number; senderIsMe: boolean; kind: string; body: string | null };
export type UsageEntry = { kind: string; provider: string; model: string; keySource: string; usage: Usage };

export type ToolCtx = {
  userId: string;
  scope: Scope;
  names: Map<string, string>;
  usernames: Map<string, string>;
  /** Set when the question is about one chat: tools cannot look anywhere else. */
  fixedConv?: string;
  /** Inclusive start / exclusive end, set for a period scope. */
  fromMs?: number;
  toMs?: number;
  deps: AiDeps;
  seen: Map<number, Seen>;
  usage: UsageEntry[];
};

export type ToolResult = { text: string; headline: string };
export type Tool = { def: ToolDef; run: (ctx: ToolCtx, args: Record<string, unknown>) => Promise<ToolResult> };

/** Thrown for problems the model can fix by calling again differently; the message is shown to it. */
export class ToolError extends Error {}

const MAX_RESULT_CHARS = 14_000;
const MAX_LINE_CHARS = 700;
const DAY = 86_400_000;

// ------------------------------------------------------------------ helpers

const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
const intArg = (v: unknown, def: number, min: number, max: number) => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.trunc(n))) : def;
};
const strArg = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const idList = (ids: number[]) => sql.raw(`ARRAY[${ids.map((n) => Math.trunc(n)).filter(Number.isSafeInteger).join(",") || "0"}]::bigint[]`);

export function toSeen(r: Record<string, unknown>, names: Map<string, string>): Seen {
  return {
    id: Number(r.id),
    conversationId: String(r.conversation_id),
    conversationName: names.get(String(r.conversation_id)) ?? "Them",
    sentAtMs: Number(r.sent_at_ms),
    senderIsMe: Boolean(r.sender_is_me),
    kind: String(r.kind),
    body: (r.body as string | null) ?? null,
  };
}

export function remember(ctx: ToolCtx, ...ms: Seen[]) {
  for (const m of ms) ctx.seen.set(m.id, m);
}

/** `#id [UTC time] Sender: text`: the id is what the model cites. */
export function line(ctx: ToolCtx, m: Seen, o: { mark?: boolean; chat?: boolean } = {}): string {
  const who = m.senderIsMe ? "Me" : m.conversationName;
  const text = m.body?.trim() ? clip(m.body.trim().replace(/\s*\n\s*/g, " ⏎ "), MAX_LINE_CHARS) : `[${m.kind === "text" ? "empty message" : m.kind}]`;
  const chat = o.chat && ctx.fixedConv === undefined ? ` (chat: ${m.conversationName})` : "";
  return `${o.mark ? "▶ " : ""}#${m.id} [${stamp(m.sentAtMs)}]${chat} ${who}: ${text}`;
}

/** Joins lines until the size cap, saying how many were left out. */
function joinCapped(lines: string[], cap = MAX_RESULT_CHARS): string {
  let size = 0;
  const out: string[] = [];
  for (const l of lines) {
    if (size + l.length > cap && out.length) {
      out.push(`… ${lines.length - out.length} more lines not shown (result too long; narrow the query or page).`);
      break;
    }
    out.push(l);
    size += l.length + 1;
  }
  return out.join("\n");
}

/** "2026", "2026-03" or "2026-03-14" → the start of that unit (UTC), or its exclusive end. */
function parseDay(v: unknown, end: boolean, label: string): number | undefined {
  const s = strArg(v);
  if (!s) return undefined;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    if (!Number.isFinite(t)) throw new ToolError(`'${label}' is not a valid date. Use YYYY-MM-DD.`);
    return end ? t + DAY : t;
  }
  m = /^(\d{4})-(\d{2})$/.exec(s);
  if (m) return Date.UTC(+m[1], +m[2] - 1 + (end ? 1 : 0), 1);
  m = /^(\d{4})$/.exec(s);
  if (m) return Date.UTC(+m[1] + (end ? 1 : 0), 0, 1);
  throw new ToolError(`'${label}' must be YYYY, YYYY-MM or YYYY-MM-DD (UTC).`);
}

/** The requested date range, narrowed to what the question's scope allows. `to` is inclusive in the arguments. */
function bounds(ctx: ToolCtx, a: Record<string, unknown>): { fromMs?: number; toMs?: number } {
  let fromMs = parseDay(a.from, false, "from");
  let toMs = parseDay(a.to, true, "to");
  if (ctx.fromMs !== undefined) fromMs = Math.max(fromMs ?? ctx.fromMs, ctx.fromMs);
  if (ctx.toMs !== undefined) toMs = Math.min(toMs ?? ctx.toMs, ctx.toMs);
  if (fromMs !== undefined && toMs !== undefined && toMs <= fromMs) throw new ToolError("That date range is empty (or outside the period this question is limited to).");
  return { fromMs, toMs };
}

/** Resolves a chat given as id, display name or username, inside what the scope allows. */
function resolveChat(ctx: ToolCtx, v: unknown): string | undefined {
  const arg = strArg(v);
  if (!arg) return ctx.fixedConv;
  let id: string | undefined;
  if (ctx.names.has(arg)) id = arg;
  else {
    const q = arg.toLowerCase().replace(/^@/, "");
    const all = [...ctx.names].map(([cid, name]) => ({ cid, name, user: (ctx.usernames.get(cid) ?? "").toLowerCase() }));
    const exact = all.filter((c) => c.name.toLowerCase() === q || c.user === q);
    const partial = all.filter((c) => c.name.toLowerCase().includes(q) || c.user.includes(q));
    const pick = exact.length === 1 ? exact : exact.length === 0 ? partial : exact;
    if (pick.length === 1) id = pick[0].cid;
    else if (pick.length === 0) throw new ToolError(`No chat matches "${arg}". Call list_conversations to see the available chats.`);
    else throw new ToolError(`"${arg}" matches several chats: ${pick.slice(0, 8).map((c) => `${c.name} (${c.cid})`).join("; ")}. Pass the id.`);
  }
  if (ctx.fixedConv && id !== ctx.fixedConv) throw new ToolError(`This question is limited to "${ctx.names.get(ctx.fixedConv)}"; other chats are not available.`);
  return id;
}

const who = (v: unknown): "me" | "them" | undefined => (v === "me" || v === "them" ? v : undefined);

function messageWhere(ctx: ToolCtx, o: { conv?: string; who?: "me" | "them"; fromMs?: number; toMs?: number; terms?: string[]; exclude?: string[] }): SQL {
  const parts: SQL[] = [sql`m.user_id = ${ctx.userId}`];
  if (o.conv) parts.push(sql`m.conversation_id = ${o.conv}`);
  if (o.who) parts.push(sql`m.sender_is_me = ${o.who === "me"}`);
  if (o.fromMs !== undefined) parts.push(sql`m.sent_at_ms >= ${o.fromMs}`);
  if (o.toMs !== undefined) parts.push(sql`m.sent_at_ms < ${o.toMs}`);
  const like = (t: string) => sql`('%' || f_like_escape(lower(f_unaccent(${t}))) || '%')`;
  for (const t of o.terms ?? []) parts.push(sql`m.body_norm LIKE ${like(t)}`);
  for (const t of o.exclude ?? []) parts.push(sql`m.body_norm NOT LIKE ${like(t)}`);
  return sql.join(parts, sql` AND `);
}

export const MSG_COLS = sql.raw("m.id, m.conversation_id, m.sent_at_ms, m.sender_is_me, m.kind, m.body");

/** Loads messages by id (this user's only) and remembers them, so evidence quoted from events/entities can be cited. */
async function loadEvidence(ctx: ToolCtx, ids: number[]): Promise<Map<number, Seen>> {
  const out = new Map<number, Seen>();
  if (ids.length === 0) return out;
  const rows = await getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE m.user_id = ${ctx.userId} AND m.id = ANY(${idList(ids)})
    ${ctx.fixedConv ? sql`AND m.conversation_id = ${ctx.fixedConv}` : sql``}
    ${ctx.fromMs !== undefined ? sql`AND m.sent_at_ms >= ${ctx.fromMs}` : sql``} ${ctx.toMs !== undefined ? sql`AND m.sent_at_ms < ${ctx.toMs}` : sql``}`);
  for (const r of rows.rows) {
    const m = toSeen(r, ctx.names);
    out.set(m.id, m);
    remember(ctx, m);
  }
  return out;
}

async function logUsage(ctx: ToolCtx, kind: string, usage: Usage, d: { provider: string; model: string; keySource: string }) {
  ctx.usage.push({ kind, provider: d.provider, model: d.model, keySource: d.keySource, usage });
}

// ------------------------------------------------------------------ roster

export type RosterRow = { id: string; name: string; username: string; messages: number; firstMs: number | null; lastMs: number | null; indexed: boolean; analysed: boolean };

export async function roster(ctx: ToolCtx, o: { query?: string; limit: number }): Promise<{ rows: RosterRow[]; total: number }> {
  const q = o.query?.toLowerCase();
  const res = await getDb().execute(sql`
    SELECT c.id, c.display_name, c.counterpart_username, c.message_count,
           (extract(epoch from c.first_message_at) * 1000)::bigint AS first_ms, (extract(epoch from c.last_message_at) * 1000)::bigint AS last_ms,
           EXISTS (SELECT 1 FROM windows w WHERE w.conversation_id = c.id AND w.embedding IS NOT NULL) AS indexed,
           EXISTS (SELECT 1 FROM dossiers d WHERE d.conversation_id = c.id AND d.global_model <> '{}'::jsonb) AS analysed
    FROM conversations c
    WHERE c.user_id = ${ctx.userId} ${ctx.fixedConv ? sql`AND c.id = ${ctx.fixedConv}` : sql``}
      ${q ? sql`AND (lower(c.display_name) LIKE ${"%" + q.replace(/[%_\\]/g, "\\$&") + "%"} OR lower(c.counterpart_username) LIKE ${"%" + q.replace(/[%_\\]/g, "\\$&") + "%"})` : sql``}
    ORDER BY c.message_count DESC, c.display_name`);
  const all = res.rows.map((r) => ({
    id: String(r.id),
    name: String(r.display_name),
    username: String(r.counterpart_username),
    messages: Number(r.message_count),
    firstMs: r.first_ms === null ? null : Number(r.first_ms),
    lastMs: r.last_ms === null ? null : Number(r.last_ms),
    indexed: Boolean(r.indexed),
    analysed: Boolean(r.analysed),
  }));
  return { rows: all.slice(0, o.limit), total: all.length };
}

export const rosterLine = (r: RosterRow) =>
  `- ${r.name} (Snapchat username: ${r.username}) · id ${r.id} · ${r.messages.toLocaleString()} messages${r.firstMs ? ` · ${stamp(r.firstMs).slice(0, 10)} → ${stamp(r.lastMs ?? r.firstMs).slice(0, 10)}` : ""} · meaning-search index: ${r.indexed ? "yes" : "no"} · analysed (events/people/summary): ${r.analysed ? "yes" : "no"}`;

// ------------------------------------------------------------------ tools

const convParam = { type: "string", description: "Chat id (uuid), display name or username. Omit to cover every chat this question allows." };
const fromParam = { type: "string", description: "Earliest date, UTC: YYYY, YYYY-MM or YYYY-MM-DD." };
const toParam = { type: "string", description: "Latest date, inclusive, UTC: YYYY, YYYY-MM or YYYY-MM-DD." };
const senderParam = { type: "string", enum: ["me", "them"], description: "Only messages sent by the user (me) or by the other person (them)." };

const listConversations: Tool = {
  def: {
    name: "list_conversations",
    description: "List the chats available for this question with their ids, Snapchat usernames, message counts, date ranges and whether they are indexed/analysed. Use it to find a chat by (part of) a name.",
    parameters: { type: "object", properties: { query: { type: "string", description: "Part of a display name or username." }, limit: { type: "integer", description: "Default 30, max 100." } } },
  },
  async run(ctx, a) {
    const { rows, total } = await roster(ctx, { query: strArg(a.query), limit: intArg(a.limit, 30, 1, 100) });
    if (rows.length === 0) return { text: "No chats match.", headline: "0 chats" };
    return { text: `${total} chat(s)${total > rows.length ? `, showing ${rows.length}` : ""}:\n${rows.map(rosterLine).join("\n")}`, headline: `${total} chats` };
  },
};

const overview: Tool = {
  def: {
    name: "conversation_overview",
    description:
      "Everything known about one chat at a glance: who it is between (display name and Snapchat username), message counts per sender, first/last message, media, busiest months, plus the analysis summary, relationship, recurring topics, people and places if the chat was analysed. Start here for questions about who someone is or what a chat is about.",
    parameters: { type: "object", properties: { conversation: convParam }, required: [] },
  },
  async run(ctx, a) {
    const id = resolveChat(ctx, a.conversation);
    if (!id) throw new ToolError("Which chat? Pass `conversation` (see list_conversations).");
    const { rows } = await roster({ ...ctx, fixedConv: id }, { limit: 1 });
    const r = rows[0];
    if (!r) throw new ToolError("Chat not found.");
    const { fromMs, toMs } = { fromMs: ctx.fromMs, toMs: ctx.toMs };
    const w = messageWhere(ctx, { conv: id, fromMs, toMs });
    const [counts, kinds, months, dossier, ents, evs] = await Promise.all([
      getDb().execute(sql`SELECT count(*)::int n, count(*) FILTER (WHERE m.sender_is_me)::int me, min(m.sent_at_ms) first_ms, max(m.sent_at_ms) last_ms FROM messages m WHERE ${w}`),
      getDb().execute(sql`SELECT m.kind, count(*)::int n FROM messages m WHERE ${w} GROUP BY 1 ORDER BY 2 DESC`),
      getDb().execute(sql`SELECT to_char(to_timestamp(m.sent_at_ms / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM') mon, count(*)::int n FROM messages m WHERE ${w} GROUP BY 1 ORDER BY 2 DESC LIMIT 5`),
      getPool().query("select global_model from dossiers where conversation_id = $1 and user_id = $2", [id, ctx.userId]),
      getPool().query("select kind, name, attributes from entities where conversation_id = $1 and user_id = $2 order by cardinality(source_message_ids) desc, name limit 25", [id, ctx.userId]),
      getPool().query("select count(*)::int n from events where conversation_id = $1 and user_id = $2", [id, ctx.userId]),
    ]);
    const c = counts.rows[0];
    const n = Number(c.n);
    const out: string[] = [
      `Chat: ${r.name} · id ${r.id}`,
      `Participants: "Me" (the account owner, whose own name is not stored) and ${r.name} (Snapchat username: ${r.username}). The display name comes from the Snapchat friends list and may be a nickname or just the username; real full names are only known if someone wrote them in a message.`,
      `Messages${fromMs !== undefined || toMs !== undefined ? " in the allowed period" : ""}: ${n.toLocaleString()} (sent by me: ${Number(c.me).toLocaleString()}, by them: ${(n - Number(c.me)).toLocaleString()})`,
      n ? `First message: ${stamp(Number(c.first_ms))} UTC · last message: ${stamp(Number(c.last_ms))} UTC` : "No messages in range.",
      `Message types: ${kinds.rows.map((k) => `${k.kind} ${k.n}`).join(", ") || "none"}`,
      `Busiest months: ${months.rows.map((m) => `${m.mon} (${m.n})`).join(", ") || "n/a"}`,
      `Meaning-search index: ${r.indexed ? "yes" : "no"} · analysed: ${r.analysed ? "yes" : "no"} · extracted events: ${evs.rows[0].n}`,
    ];
    const g = dossier.rows[0]?.global_model as Record<string, unknown> | undefined;
    if (g && Object.keys(g).length) {
      out.push("", "Analysis summary (machine-generated from the chat; treat as leads and verify in messages when it matters):");
      if (g.summary) out.push(`Summary: ${String(g.summary)}`);
      if (g.relationship) out.push(`Relationship: ${String(g.relationship)}`);
      if (Array.isArray(g.recurring_topics) && g.recurring_topics.length) out.push(`Recurring topics: ${g.recurring_topics.join(", ")}`);
      if (Array.isArray(g.people) && g.people.length) out.push(`People mentioned: ${JSON.stringify(g.people).slice(0, 1200)}`);
    }
    if (ents.rows.length) out.push("", `Known people/places/things: ${ents.rows.map((e) => `${e.name} (${e.kind})`).join("; ")}`);
    return { text: out.join("\n"), headline: `${r.name}: ${n.toLocaleString()} messages` };
  },
};

const searchMessages: Tool = {
  def: {
    name: "search_messages",
    description:
      'Exact-word search over message text. Matches partial words and ignores case and accents ("hab" finds "hablar"). Syntax: `word word` = all must appear; "exact phrase"; -word excludes. Returns individual messages (with ids you can cite and read around). Try several phrasings, stems and languages; set match="any" to OR the words; fuzzy=true tolerates typos; order="oldest" finds the first mention, "newest" the latest.',
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: 'Words to find, e.g. `my name is`, `"full name"`, `birthday -party`.' },
        conversation: convParam,
        sender: senderParam,
        from: fromParam,
        to: toParam,
        match: { type: "string", enum: ["all", "any"], description: "all (default): every word must appear in the message. any: at least one." },
        order: { type: "string", enum: ["relevance", "oldest", "newest"], description: "Default relevance." },
        fuzzy: { type: "boolean", description: "Tolerate typos (words of 4+ letters)." },
        limit: { type: "integer", description: "Messages to return, default 12, max 60. Over 15, the surrounding-context lines are left out so you can list many mentions compactly (e.g. every mention of a name, order=oldest)." },
        offset: { type: "integer", description: "Skip this many results (paging)." },
      },
      required: ["query"],
    },
  },
  async run(ctx, a) {
    const query = strArg(a.query);
    if (!query) throw new ToolError("`query` is required.");
    const { terms, exclude } = parseQuery(query);
    if (terms.length === 0) throw new ToolError("The query has no searchable words.");
    const conv = resolveChat(ctx, a.conversation);
    const { fromMs, toMs } = bounds(ctx, a);
    const filters: Filters = { conversationId: conv, who: who(a.sender), fromMs, toMs };
    const order = a.order === "oldest" || a.order === "newest" ? a.order : "relevance";
    const limit = intArg(a.limit, 12, 1, 60);
    const offset = intArg(a.offset, 0, 0, 10_000);
    const r = await keywordSearch(ctx.userId, { terms, exclude, mode: a.match === "any" ? "any" : "all", fuzzy: a.fuzzy === true }, filters, { limit, offset, order });
    if (r.hits.length === 0)
      return {
        text: `No messages match ${JSON.stringify(query)}${offset ? " on this page" : ""}. Try: fewer or shorter words (a stem like "cumple" finds "cumpleaños"), match="any", fuzzy=true, another language, or search_meaning.`,
        headline: `0 matches for "${clip(query, 40)}"`,
      };
    const lines: string[] = [];
    for (const h of r.hits) {
      const s: Seen = { id: h.id, conversationId: h.conversationId, conversationName: h.conversationName, sentAtMs: h.sentAtMs, senderIsMe: h.senderIsMe, kind: h.kind, body: h.body };
      remember(ctx, s);
      lines.push(line(ctx, s, { chat: true }));
      if (limit <= 15 && h.prev) lines.push(`    ↑ before: ${clip(h.prev.replace(/\s+/g, " "), 160)}`);
      if (limit <= 15 && h.next) lines.push(`    ↓ after: ${clip(h.next.replace(/\s+/g, " "), 160)}`);
    }
    const total = `${r.total.toLocaleString()}${r.totalCapped ? "+" : ""}`;
    const more = r.total > offset + r.hits.length ? ` Use offset=${offset + r.hits.length} for more.` : "";
    return { text: `${total} message(s) match; showing ${offset + 1}-${offset + r.hits.length}, ordered by ${order}.${more}\n${joinCapped(lines)}`, headline: `${total} matches for "${clip(query, 40)}"` };
  },
};

const searchMeaning: Tool = {
  def: {
    name: "search_meaning",
    description:
      "Search by meaning rather than exact words (finds messages about a topic even if the words differ, across languages). Works only on chats that are indexed. Returns individual messages ranked by similarity. Use it for concepts (\"when did we argue\", \"plans to travel\") and when exact-word searches come up empty.",
    parameters: {
      type: "object",
      properties: { query: { type: "string", description: "Describe what you are looking for in a sentence." }, conversation: convParam, sender: senderParam, from: fromParam, to: toParam, limit: { type: "integer", description: "Default 12, max 30." } },
      required: ["query"],
    },
  },
  async run(ctx, a) {
    const query = strArg(a.query);
    if (!query) throw new ToolError("`query` is required.");
    if (!ctx.deps.embedder) return { text: "Meaning search is unavailable (no embedding key). Use search_messages instead.", headline: "meaning search unavailable" };
    const conv = resolveChat(ctx, a.conversation);
    const { fromMs, toMs } = bounds(ctx, a);
    const r = await meaningSearch(ctx.userId, query, ctx.deps.embedder, { conversationId: conv, who: who(a.sender), fromMs, toMs }, intArg(a.limit, 12, 1, 30));
    await logUsage(ctx, "embed-query", r.usage, ctx.deps.embedder);
    if (r.passages === 0) return { text: "Nothing is indexed for meaning search in this scope (the chat needs Analysis → Index for search). Use search_messages and read_messages instead.", headline: "no indexed passages" };
    if (r.hits.length === 0) return { text: "No messages matched by meaning in the closest passages.", headline: "0 meaning matches" };
    const lines = r.hits.map((h) => {
      const s: Seen = { id: h.id, conversationId: h.conversationId, conversationName: h.conversationName, sentAtMs: h.sentAtMs, senderIsMe: h.senderIsMe, kind: h.kind, body: h.body };
      remember(ctx, s);
      return `${line(ctx, s, { chat: true })}  (similarity ${h.score.toFixed(2)})`;
    });
    return { text: `${r.hits.length} closest message(s) by meaning (similarity is relative; weak ones may be unrelated):\n${joinCapped(lines)}`, headline: `${r.hits.length} meaning matches for "${clip(query, 40)}"` };
  },
};

const readMessages: Tool = {
  def: {
    name: "read_messages",
    description:
      "Read messages in order. Two modes: (1) around a message: pass `around_message_id` (from any earlier result) with before/after counts to see the conversation around it; (2) a range of a chat: pass `conversation` with from/to (or neither, for the very beginning) and page with after_message_id / before_message_id; newest_first=true reads the latest messages. Always read around a hit before drawing conclusions about its context.",
    parameters: {
      type: "object",
      properties: {
        around_message_id: { type: "integer", description: "Message id to centre on." },
        before: { type: "integer", description: "Messages before the anchor, default 8, max 40." },
        after: { type: "integer", description: "Messages after the anchor, default 8, max 40." },
        conversation: convParam,
        from: fromParam,
        to: toParam,
        after_message_id: { type: "integer", description: "Continue after this message (paging forward)." },
        before_message_id: { type: "integer", description: "Continue before this message (paging backward)." },
        newest_first: { type: "boolean", description: "Read the latest messages in the range instead of the earliest." },
        limit: { type: "integer", description: "Range mode page size, default 40, max 80." },
      },
    },
  },
  async run(ctx, a) {
    const { fromMs, toMs } = bounds(ctx, a);
    const scopeSql = (extra: SQL) =>
      sql`m.user_id = ${ctx.userId} ${ctx.fixedConv ? sql`AND m.conversation_id = ${ctx.fixedConv}` : sql``}
          ${ctx.fromMs !== undefined ? sql`AND m.sent_at_ms >= ${ctx.fromMs}` : sql``} ${ctx.toMs !== undefined ? sql`AND m.sent_at_ms < ${ctx.toMs}` : sql``} ${extra}`;

    const anchorId = a.around_message_id === undefined ? undefined : intArg(a.around_message_id, 0, 1, Number.MAX_SAFE_INTEGER);
    if (anchorId) {
      const an = (await getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${scopeSql(sql`AND m.id = ${anchorId}`)}`)).rows[0];
      if (!an) throw new ToolError(`Message #${anchorId} is not available in this question's scope.`);
      const anchor = toSeen(an, ctx.names);
      const nb = intArg(a.before, 8, 0, 40);
      const na = intArg(a.after, 8, 0, 40);
      const [bef, aft] = await Promise.all([
        getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${scopeSql(sql`AND m.conversation_id = ${anchor.conversationId} AND (m.sent_at_ms, m.id) < (${anchor.sentAtMs}, ${anchor.id})`)} ORDER BY m.sent_at_ms DESC, m.id DESC LIMIT ${nb}`),
        getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${scopeSql(sql`AND m.conversation_id = ${anchor.conversationId} AND (m.sent_at_ms, m.id) > (${anchor.sentAtMs}, ${anchor.id})`)} ORDER BY m.sent_at_ms, m.id LIMIT ${na}`),
      ]);
      const all = [...bef.rows.reverse().map((r) => toSeen(r, ctx.names)), anchor, ...aft.rows.map((r) => toSeen(r, ctx.names))];
      remember(ctx, ...all);
      return { text: `Messages around #${anchor.id} in ${anchor.conversationName} (▶ = the anchor):\n${joinCapped(all.map((m) => line(ctx, m, { mark: m.id === anchor.id })))}`, headline: `${all.length} messages around #${anchor.id}` };
    }

    const conv = resolveChat(ctx, a.conversation);
    if (!conv) throw new ToolError("Pass `around_message_id`, or `conversation` to read a range (see list_conversations).");
    const limit = intArg(a.limit, 40, 1, 80);
    const cursor = async (v: unknown) => {
      const id = v === undefined ? undefined : intArg(v, 0, 1, Number.MAX_SAFE_INTEGER);
      if (!id) return undefined;
      const r = (await getDb().execute(sql`SELECT m.id, m.sent_at_ms FROM messages m WHERE ${scopeSql(sql`AND m.conversation_id = ${conv} AND m.id = ${id}`)}`)).rows[0];
      if (!r) throw new ToolError(`Message #${id} is not in this chat/range.`);
      return { ms: Number(r.sent_at_ms), id: Number(r.id) };
    };
    const after = await cursor(a.after_message_id);
    const before = await cursor(a.before_message_id);
    const newest = a.newest_first === true || (!!before && !after);
    const base = messageWhere(ctx, { conv, fromMs, toMs });
    const pos = [after ? sql`(m.sent_at_ms, m.id) > (${after.ms}, ${after.id})` : null, before ? sql`(m.sent_at_ms, m.id) < (${before.ms}, ${before.id})` : null].filter((x): x is SQL => !!x);
    const w = pos.length ? sql`${base} AND ${sql.join(pos, sql` AND `)}` : base;
    const [rows, cnt] = await Promise.all([
      getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${w} ORDER BY m.sent_at_ms ${newest ? sql`DESC` : sql`ASC`}, m.id ${newest ? sql`DESC` : sql`ASC`} LIMIT ${limit}`),
      getDb().execute(sql`SELECT count(*)::int n FROM messages m WHERE ${w}`),
    ]);
    const msgs = (newest ? rows.rows.reverse() : rows.rows).map((r) => toSeen(r, ctx.names));
    if (msgs.length === 0) return { text: "No messages in that range.", headline: "0 messages" };
    remember(ctx, ...msgs);
    const left = Number(cnt.rows[0].n) - msgs.length;
    const next = left > 0 ? `\n${left} more message(s) ${newest ? "before" : "after"} this page: continue with ${newest ? `before_message_id=${msgs[0].id}&newest_first=true` : `after_message_id=${msgs[msgs.length - 1].id}`}.` : "";
    return { text: `${msgs.length} message(s) in ${ctx.names.get(conv)}:\n${joinCapped(msgs.map((m) => line(ctx, m)))}${next}`, headline: `${msgs.length} messages (${stamp(msgs[0].sentAtMs).slice(0, 10)} → ${stamp(msgs[msgs.length - 1].sentAtMs).slice(0, 10)})` };
  },
};

const GROUPS: Record<string, { key: SQL; label: string }> = {
  day: { key: sql`to_char(to_timestamp(m.sent_at_ms / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD')`, label: "day" },
  month: { key: sql`to_char(to_timestamp(m.sent_at_ms / 1000.0) AT TIME ZONE 'UTC', 'YYYY-MM')`, label: "month" },
  year: { key: sql`to_char(to_timestamp(m.sent_at_ms / 1000.0) AT TIME ZONE 'UTC', 'YYYY')`, label: "year" },
  weekday: { key: sql`to_char(to_timestamp(m.sent_at_ms / 1000.0) AT TIME ZONE 'UTC', 'ID" "Dy')`, label: "weekday (1=Mon)" },
  hour: { key: sql`to_char(to_timestamp(m.sent_at_ms / 1000.0) AT TIME ZONE 'UTC', 'HH24')`, label: "hour of day (UTC)" },
  sender: { key: sql`CASE WHEN m.sender_is_me THEN 'me' ELSE 'them' END`, label: "sender" },
  conversation: { key: sql`m.conversation_id::text`, label: "chat" },
};

const countMessages: Tool = {
  def: {
    name: "count_messages",
    description:
      "Count messages, optionally containing some words, and break the count down by day/month/year/weekday/hour/sender/chat. Also returns the first and last matching message. Use it for \"how many\", \"how often\", \"when did we first/last\", \"who talks more\", \"busiest period\". Matching is partial-word, case- and accent-insensitive; same syntax as search_messages (words must all appear, \"phrases\", -exclude).",
    parameters: {
      type: "object",
      properties: {
        term: { type: "string", description: "Words that must appear in the message. Omit to count all messages." },
        conversation: convParam,
        sender: senderParam,
        from: fromParam,
        to: toParam,
        group_by: { type: "string", enum: ["none", ...Object.keys(GROUPS)] },
        limit: { type: "integer", description: "Max groups, default 40, max 120. Groups are ordered by count (highest first) unless sort_by_key is true." },
        sort_by_key: { type: "boolean", description: "Order groups chronologically / by key instead of by count." },
      },
    },
  },
  async run(ctx, a) {
    const q = strArg(a.term) ? parseQuery(String(a.term)) : { terms: [], exclude: [] };
    if (strArg(a.term) && q.terms.length === 0 && q.exclude.length === 0) throw new ToolError("`term` has no searchable words.");
    const conv = resolveChat(ctx, a.conversation);
    const { fromMs, toMs } = bounds(ctx, a);
    const w = messageWhere(ctx, { conv, who: who(a.sender), fromMs, toMs, terms: q.terms, exclude: q.exclude });
    const hasText = q.terms.length > 0 || q.exclude.length > 0;
    const [tot, first, last] = await Promise.all([
      getDb().execute(sql`SELECT count(*)::int n, count(*) FILTER (WHERE m.sender_is_me)::int me FROM messages m WHERE ${w}`),
      getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${w} ORDER BY m.sent_at_ms, m.id LIMIT 1`),
      getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${w} ORDER BY m.sent_at_ms DESC, m.id DESC LIMIT 1`),
    ]);
    const n = Number(tot.rows[0].n);
    const me = Number(tot.rows[0].me);
    const out = [`${n.toLocaleString()} message(s)${hasText ? ` matching ${JSON.stringify(a.term)}` : ""} (sent by me ${me.toLocaleString()}, by them ${(n - me).toLocaleString()}).`];
    if (n) {
      const f = toSeen(first.rows[0], ctx.names);
      const l = toSeen(last.rows[0], ctx.names);
      remember(ctx, f, l);
      out.push(`First: ${line(ctx, f, { chat: true })}`, `Last:  ${line(ctx, l, { chat: true })}`);
    }
    const g = typeof a.group_by === "string" ? GROUPS[a.group_by] : undefined;
    if (g && n) {
      const limit = intArg(a.limit, 40, 1, 120);
      const rows = await getDb().execute(sql`SELECT ${g.key} AS k, count(*)::int n FROM messages m WHERE ${w} GROUP BY 1 ORDER BY ${a.sort_by_key === true ? sql`1 ASC` : sql`2 DESC, 1`} LIMIT ${limit}`);
      out.push(`By ${g.label}${rows.rows.length === limit ? ` (top ${limit})` : ""}:`);
      out.push(rows.rows.map((r) => `  ${a.group_by === "conversation" ? (ctx.names.get(String(r.k)) ?? r.k) : r.k}: ${r.n}`).join("\n"));
    }
    return { text: out.join("\n"), headline: `${n.toLocaleString()} messages${strArg(a.term) ? ` for "${clip(String(a.term), 30)}"` : ""}` };
  },
};

const getEvents: Tool = {
  def: {
    name: "get_events",
    description:
      "Notable events extracted from analysed chats (trips, plans, arguments, milestones…) with dates and the messages that evidence them. Only exists for chats that had a full analysis. Good for overview and timeline questions; verify important details in the messages.",
    parameters: { type: "object", properties: { query: { type: "string", description: "Topic to look for; omit for a chronological list." }, conversation: convParam, from: fromParam, to: toParam, limit: { type: "integer", description: "Default 12, max 30." } } },
  },
  async run(ctx, a) {
    const conv = resolveChat(ctx, a.conversation);
    const { fromMs, toMs } = bounds(ctx, a);
    const limit = intArg(a.limit, 12, 1, 30);
    const query = strArg(a.query);
    const conds: SQL[] = [sql`e.user_id = ${ctx.userId}`];
    if (conv) conds.push(sql`e.conversation_id = ${conv}`);
    if (fromMs !== undefined) conds.push(sql`e.occurred_at >= to_timestamp(${fromMs} / 1000.0)`);
    if (toMs !== undefined) conds.push(sql`e.occurred_at < to_timestamp(${toMs} / 1000.0)`);
    let order = sql`e.occurred_at ASC NULLS LAST, e.id`;
    if (query) {
      if (ctx.deps.embedder) {
        const emb = await ctx.deps.embedder.embed([query.slice(0, 1000)]);
        await logUsage(ctx, "embed-query", emb.usage, ctx.deps.embedder);
        order = sql`e.embedding <=> ${`[${emb.vectors[0].join(",")}]`}::vector`;
        conds.push(sql`e.embedding IS NOT NULL`);
      } else {
        const words = parseQuery(query).terms;
        if (words.length) conds.push(sql`(${sql.join(words.map((t) => sql`lower(e.title || ' ' || e.summary) LIKE ${"%" + t.toLowerCase().replace(/[%_\\]/g, "\\$&") + "%"}`), sql` OR `)})`);
      }
    }
    const rows = (await getDb().execute(sql`SELECT e.conversation_id, e.occurred_at, e.title, e.summary, e.source_message_ids FROM events e WHERE ${sql.join(conds, sql` AND `)} ORDER BY ${order} LIMIT ${limit}`)).rows;
    if (rows.length === 0) return { text: "No extracted events match. The chat may not have had a full analysis; use search_messages / read_messages.", headline: "0 events" };
    const evid = await loadEvidence(ctx, rows.flatMap((r) => ((r.source_message_ids as string[]) ?? []).slice(0, 2).map(Number)));
    const lines = rows.map((r) => {
      const ids = ((r.source_message_ids as string[]) ?? []).slice(0, 2).map(Number).filter((id) => evid.has(id));
      return `${r.occurred_at ? new Date(r.occurred_at as string).toISOString().slice(0, 10) : "undated"} · ${ctx.names.get(String(r.conversation_id)) ?? "chat"} — ${r.title}: ${r.summary}${ids.length ? `\n${ids.map((id) => `    evidence ${line(ctx, evid.get(id)!)}`).join("\n")}` : ""}`;
    });
    return { text: `${rows.length} event(s):\n${joinCapped(lines)}`, headline: `${rows.length} events${query ? ` for "${clip(query, 30)}"` : ""}` };
  },
};

const getEntities: Tool = {
  def: {
    name: "get_entities",
    description: "People, places and other named things extracted from analysed chats, with attributes and evidence. Useful to find names, nicknames and who someone mentions. Only exists for fully analysed chats.",
    parameters: { type: "object", properties: { query: { type: "string", description: "Part of a name." }, kind: { type: "string", description: "e.g. person, place, organization." }, conversation: convParam, limit: { type: "integer", description: "Default 25, max 60." } } },
  },
  async run(ctx, a) {
    const conv = resolveChat(ctx, a.conversation);
    const conds: SQL[] = [sql`e.user_id = ${ctx.userId}`];
    if (conv) conds.push(sql`e.conversation_id = ${conv}`);
    if (strArg(a.kind)) conds.push(sql`lower(e.kind) = ${String(a.kind).toLowerCase()}`);
    if (strArg(a.query)) conds.push(sql`lower(f_unaccent(e.name)) LIKE ${"%" + String(a.query).toLowerCase().replace(/[%_\\]/g, "\\$&") + "%"}`);
    const rows = (await getDb().execute(sql`SELECT e.conversation_id, e.kind, e.name, e.attributes, e.source_message_ids FROM entities e WHERE ${sql.join(conds, sql` AND `)} ORDER BY cardinality(e.source_message_ids) DESC, e.name LIMIT ${intArg(a.limit, 25, 1, 60)}`)).rows;
    if (rows.length === 0) return { text: "No extracted entities match (the chat may not have had a full analysis).", headline: "0 entities" };
    const evid = await loadEvidence(ctx, rows.map((r) => Number(((r.source_message_ids as string[]) ?? [])[0])).filter(Number.isFinite));
    const lines = rows.map((r) => {
      const id = Number(((r.source_message_ids as string[]) ?? [])[0]);
      const attrs = r.attributes && Object.keys(r.attributes as object).length ? ` ${clip(JSON.stringify(r.attributes), 220)}` : "";
      return `${r.name} (${r.kind}) · ${ctx.names.get(String(r.conversation_id)) ?? "chat"}${attrs}${evid.has(id) ? `\n    evidence ${line(ctx, evid.get(id)!)}` : ""}`;
    });
    return { text: `${rows.length} entit(y/ies):\n${joinCapped(lines)}`, headline: `${rows.length} entities` };
  },
};


const fold = (t: string) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const SCAN_LIMIT = 30_000;
const NAME_STOP = new Set("hola hey hi hello hello ok okay si yes no thanks gracias sorry lol haha the and but que como pero para por con de del la el los las un una mi tu you me i my your what when where how why".split(" "));

const findFullNames: Tool = {
  def: {
    name: "find_full_names",
    description:
      'Find how a person\'s name is written out in full. Give a first name (or any part of a name) and it scans every message mentioning it and tallies the capitalised words right next to it ("Esther Gomez", "Maria Esther Lopez"), with counts per sender and an example message to cite. Use it for any "what is their full name / surname / how is X spelled" question, once for each known part of the name (also for the user\'s own name). Much better than reading search results, because common names match thousands of messages.',
    parameters: { type: "object", properties: { name: { type: "string", description: "A first name or part of a name, e.g. Esther." }, conversation: convParam, sender: senderParam, from: fromParam, to: toParam, limit: { type: "integer", description: "Candidates to return, default 15, max 40." } }, required: ["name"] },
  },
  async run(ctx, a) {
    const name = strArg(a.name);
    if (!name || name.length < 2) throw new ToolError("`name` is required (at least 2 letters).");
    const key = fold(name.split(/\s+/)[0]);
    const conv = resolveChat(ctx, a.conversation);
    const { fromMs, toMs } = bounds(ctx, a);
    const rows = (await getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${messageWhere(ctx, { conv, who: who(a.sender), fromMs, toMs, terms: [key] })} ORDER BY m.sent_at_ms, m.id LIMIT ${SCAN_LIMIT}`)).rows;
    type Cand = { text: string; n: number; me: number; example: Seen; days: Set<string>; firstMs: number; lastMs: number };
    const cands = new Map<string, Cand>();
    const cap = /^\p{Lu}[\p{L}'’-]*$/u;
    for (const r of rows) {
      const m = toSeen(r, ctx.names);
      // tokens alternate words and separators; a candidate is capitalised words joined by single spaces
      const words = (m.body ?? "").match(/[\p{L}][\p{L}'’-]*|[^\p{L}]+/gu) ?? [];
      for (let i = 0; i < words.length; i++) {
        if (!/^\p{L}/u.test(words[i]) || fold(words[i]) !== key) continue;
        const before: string[] = [];
        for (let j = i - 2; j >= 0 && before.length < 2 && words[j + 1] === " " && cap.test(words[j]) && !NAME_STOP.has(fold(words[j])); j -= 2) before.unshift(words[j]);
        const after: string[] = [];
        for (let j = i + 2; j < words.length && after.length < 3 && words[j - 1] === " " && cap.test(words[j]) && !NAME_STOP.has(fold(words[j])); j += 2) after.push(words[j]);
        const forms = new Set<string>();
        if (after.length) for (let k = 1; k <= after.length; k++) forms.add([words[i], ...after.slice(0, k)].join(" "));
        if (before.length) for (let k = 1; k <= before.length; k++) forms.add([...before.slice(-k), words[i]].join(" "));
        for (const f of forms) {
          const c = cands.get(f) ?? { text: f, n: 0, me: 0, example: m, days: new Set<string>(), firstMs: m.sentAtMs, lastMs: m.sentAtMs };
          c.n++;
          c.days.add(stamp(m.sentAtMs).slice(0, 10));
          c.lastMs = m.sentAtMs;
          if (m.senderIsMe) c.me++;
          cands.set(f, c);
        }
      }
    }
    const ranked = [...cands.values()].sort((x, y) => y.n - x.n || y.text.length - x.text.length).slice(0, intArg(a.limit, 15, 1, 40));
    if (ranked.length === 0) return { text: `${rows.length.toLocaleString()} message(s) mention "${name}", but none writes it next to another capitalised word. Try the other spelling, a nickname, or search_messages for "my name is".`, headline: `no full-name forms for "${name}"` };

    // Words written on their own ("Fidalgo") are how people state a name part themselves: show who, and when.
    const parts = [...new Set(ranked.flatMap((c) => c.text.split(" ")).map(fold))].filter((w) => w !== key && w.length >= 3).slice(0, 12);
    const standalone = parts.length
      ? (await getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${messageWhere(ctx, { conv, fromMs, toMs })} AND lower(f_unaccent(btrim(m.body, ' .,!?¡¿'))) IN (${sql.join(parts.map((w) => sql`${w}`), sql`, `)}) ORDER BY m.sent_at_ms, m.id LIMIT 40`)).rows.map((r) => toSeen(r, ctx.names))
      : [];
    const selfLines: string[] = [];
    for (const w of parts) {
      const hits = standalone.filter((m) => fold(m.body ?? "").replace(/[^\p{L}]/gu, "") === w.replace(/[^\p{L}]/gu, ""));
      if (!hits.length) continue;
      remember(ctx, ...hits.slice(0, 2));
      // The lead-up is what shows whether it was an answer to "what's your last name?" or just a word.
      const first = hits.find((h) => !h.senderIsMe) ?? hits[0];
      const lead = (await getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE m.user_id = ${ctx.userId} AND m.conversation_id = ${first.conversationId} AND (m.sent_at_ms, m.id) < (${first.sentAtMs}, ${first.id}) ORDER BY m.sent_at_ms DESC, m.id DESC LIMIT 8`)).rows.reverse().map((r) => toSeen(r, ctx.names));
      remember(ctx, ...lead);
      selfLines.push(
        `  "${w}" sent on its own ${hits.length}× (by them ${hits.filter((h) => !h.senderIsMe).length}×, by me ${hits.filter((h) => h.senderIsMe).length}×). The ${first.senderIsMe ? "first (by me)" : "first by them"}, with the messages just before it:\n${[...lead, first].map((m) => `      ${line(ctx, m, { mark: m.id === first.id })}`).join("\n")}`,
      );
    }

    // "Esther Donut Gomez Fidalgo" and "Esther Gomez Fidalgo" both occurring: Donut is probably a nickname slipped in between.
    const all = [...cands.values()];
    const inserts: string[] = [];
    for (const long of ranked) {
      const lw = long.text.split(" ");
      for (let k = 1; k < lw.length - 1; k++) {
        const short = [...lw.slice(0, k), ...lw.slice(k + 1)].join(" ");
        const sc = all.find((c) => c.text === short);
        if (sc && sc.n >= 1) inserts.push(`  "${lw[k]}" appears between the parts in "${long.text}" (${long.n}×) but is absent in "${sc.text}" (${sc.n}×): likely a nickname or joke word, not part of the name`);
      }
    }

    const lines = ranked.map((c) => {
      remember(ctx, c.example);
      const span = c.days.size > 1 ? `on ${c.days.size} different days, ${stamp(c.firstMs).slice(0, 10)} → ${stamp(c.lastMs).slice(0, 10)}` : `on ${stamp(c.firstMs).slice(0, 10)}`;
      return `"${c.text}" — ${c.n}× ${span} (written by me ${c.me}×, by them ${c.n - c.me}×). Example: ${line(ctx, c.example, { chat: true })}`;
    });
    const capped = rows.length >= SCAN_LIMIT ? ` (scanned the first ${SCAN_LIMIT.toLocaleString()}; narrow with dates for more)` : "";
    return {
      text: [
        `${rows.length.toLocaleString()} message(s) mention "${name}"${capped}. Capitalised words next to it, most frequent first. These are patterns, not facts: a word may be a greeting, a place or a typo. Repetition on many different days is strong evidence; verify with read_messages and note who wrote it.`,
        joinCapped(lines),
        selfLines.length ? `\nName parts that were sent as a message of their own (how people state a name; check who sent it):\n${selfLines.join("\n")}` : "",
        inserts.length ? `\nLikely nickname/joke words:\n${[...new Set(inserts)].join("\n")}` : "",
      ].filter(Boolean).join("\n"),
      headline: `${ranked.length} forms for "${name}" (top: ${ranked[0].text}, ${ranked[0].n}×)`,
    };
  },
};


const SQL_MAX_ROWS = 200;
const SQL_TIMEOUT_MS = 8000;
const cell = (v: unknown): string => {
  if (v === null || v === undefined) return "NULL";
  if (v instanceof Date) return v.toISOString().replace(".000Z", "Z");
  const t = typeof v === "object" ? JSON.stringify(v) : String(v);
  return clip(t.replace(/\s*\n\s*/g, " ⏎ "), 300);
};

const runSql: Tool = {
  def: {
    name: "run_sql",
    description: `Run one read-only SQL SELECT (PostgreSQL) over this question's chats. The most flexible tool: use it whenever the other tools don't fit. Regex over everything, "every message containing X in date order", groupings, "who wrote this first", comparisons, joining messages to neighbours with window functions (lag/lead) and so on. You see only what this question may see; nothing can be changed.
Tables (already limited to this question's scope):
  messages(id, conversation_id, chat, sender 'me'|'them', sent_at timestamptz UTC, sent_at_ms bigint, kind 'text'|'media'|'voice'|'sticker'|…, body, body_norm, is_saved)   -- body_norm = lowercase, accent-free copy of body, good for LIKE '%word%'; body keeps the original capitalisation for regexes
  chats(id, name, username, message_count, first_message_at, last_message_at)
  events(id, conversation_id, chat, occurred_at, title, summary, source_message_ids)
  entities(id, conversation_id, chat, kind, name, attributes jsonb, source_message_ids)
Helpers: f_unaccent(text); regex operators ~ and ~* (POSIX classes, e.g. '[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+'); regexp_matches, regexp_split_to_table, string_agg, lag/lead, date_trunc, to_char.
Include the id AND body columns in the SELECT for any message you want to cite or read (they become citeable as [#id]). A single statement, at most ${SQL_MAX_ROWS} rows, ${SQL_TIMEOUT_MS / 1000}s. Examples:
  select id, sender, sent_at, body from messages where body_norm like '%fidalgo%' order by sent_at_ms
  select id, sender, body from messages where sent_at_ms between 1699000000000 and 1699003600000 order by sent_at_ms
  select sender, count(*) from messages where body ~* 'esther [A-Z]' group by 1`,
    parameters: { type: "object", properties: { query: { type: "string", description: "One SELECT (or WITH … SELECT) statement." }, why: { type: "string", description: "A few words on what you are checking (shown in the steps trail)." } }, required: ["query"] },
  },
  async run(ctx, a) {
    let q = strArg(a.query) ?? "";
    q = q.replace(/[;\s]+$/g, "");
    if (!q) throw new ToolError("`query` is required.");
    if (!/^\s*(select|with)\b/i.test(q)) throw new ToolError("Only a single SELECT (or WITH … SELECT) statement is allowed.");
    const pool = getPool();
    const token = randomUUID();
    await pool.query("delete from ask_scopes where created_at < now() - interval '1 hour'");
    await pool.query("insert into ask_scopes (token, user_id, conversation_id, from_ms, to_ms) values ($1, $2, $3, $4, $5)", [token, ctx.userId, ctx.fixedConv ?? null, ctx.fromMs ?? null, ctx.toMs ?? null]);
    const client = await pool.connect();
    let res;
    try {
      await client.query("BEGIN READ ONLY");
      await client.query("SET LOCAL ROLE ask_reader");
      await client.query(`SET LOCAL statement_timeout = ${SQL_TIMEOUT_MS}`);
      await client.query("SET LOCAL search_path = ask, public");
      await client.query("select set_config('ask.token', $1, true)", [token]);
      // A bound parameter forces the extended protocol, which accepts exactly one statement.
      res = await client.query({ text: `select * from (${q}) as ask_query limit $1`, values: [SQL_MAX_ROWS + 1] });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "failed";
      throw new ToolError(`SQL error: ${/statement timeout/.test(msg) ? `took longer than ${SQL_TIMEOUT_MS / 1000}s; narrow it (filters, LIMIT) and retry` : clip(msg, 300)}`);
    } finally {
      await client.query("ROLLBACK").catch(() => {});
      client.release();
      await pool.query("delete from ask_scopes where token = $1", [token]).catch(() => {});
    }
    const cols = res.fields.map((f) => f.name);
    const more = res.rows.length > SQL_MAX_ROWS;
    const rows = res.rows.slice(0, SQL_MAX_ROWS) as Record<string, unknown>[];
    if (cols.includes("id") && cols.includes("body")) await loadEvidence(ctx, rows.map((r) => Number(r.id)).filter(Number.isSafeInteger));
    if (rows.length === 0) return { text: "0 rows.", headline: "0 rows" };
    const lines = [cols.join(" | "), ...rows.map((r) => cols.map((c) => cell(r[c])).join(" | "))];
    return { text: `${rows.length} row(s)${more ? ` (stopped at ${SQL_MAX_ROWS}; add filters or LIMIT)` : ""}:\n${joinCapped(lines)}`, headline: `${rows.length}${more ? "+" : ""} row(s)${strArg(a.why) ? `: ${clip(String(a.why), 60)}` : ""}` };
  },
};

const SUMMARY_CHUNK_CHARS = 10_000;
const SUMMARY_MAX_CHUNKS = 24;
const SUMMARY_MAX_CHARS = 400_000;

const summarizePeriod: Tool = {
  def: {
    name: "summarize_period",
    description:
      "Have a stretch of one chat read part by part and summarised (up to ~400k characters, a few weeks of a busy chat; larger ranges are refused with advice on what fits). Use for \"what happened in March\", \"summarise our chat\", \"how did things change over the year\". Returns summaries of consecutive parts, each anchored to message ids you can cite or read around. More expensive than search; prefer search/count for specific facts.",
    parameters: {
      type: "object",
      properties: { conversation: convParam, from: fromParam, to: toParam, focus: { type: "string", description: "Optional: what to pay attention to while summarising." } },
      required: ["from", "to"],
    },
  },
  async run(ctx, a) {
    if (!ctx.deps.llm) throw new ToolError("No language model available for summaries.");
    const conv = resolveChat(ctx, a.conversation);
    if (!conv) throw new ToolError("Pass `conversation` (summaries are per chat).");
    const { fromMs, toMs } = bounds(ctx, a);
    if (fromMs === undefined || toMs === undefined) throw new ToolError("`from` and `to` are required.");
    const rows = (await getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE ${messageWhere(ctx, { conv, fromMs, toMs })} ORDER BY m.sent_at_ms, m.id LIMIT 100000`)).rows;
    if (rows.length === 0) return { text: "There are no messages in that range.", headline: "0 messages" };
    const msgs: FmtMessage[] = rows.map((r) => {
      const s = toSeen(r, ctx.names);
      return { id: s.id, conversationId: s.conversationId, conversationName: s.conversationName, sentAtMs: s.sentAtMs, senderIsMe: s.senderIsMe, kind: s.kind, body: s.body };
    });
    const total = msgs.reduce((n, m) => n + (m.body?.length ?? 8) + 30, 0);
    const chunks = chunkMessages(msgs, SUMMARY_CHUNK_CHARS);
    if (total > SUMMARY_MAX_CHARS || chunks.length > SUMMARY_MAX_CHUNKS) {
      // Say exactly what would fit, so the model doesn't have to guess date ranges one failure at a time.
      const budget = Math.min(SUMMARY_MAX_CHARS, SUMMARY_MAX_CHUNKS * SUMMARY_CHUNK_CHARS * 0.7);
      let used = 0;
      let k = 0;
      while (k < msgs.length && used + (msgs[k].body?.length ?? 8) + 30 <= budget) used += (msgs[k++].body?.length ?? 8) + 30;
      const fit = k > 0 ? `${stamp(msgs[0].sentAtMs).slice(0, 10)} to ${stamp(msgs[k - 1].sentAtMs).slice(0, 10)}` : "a single day";
      const days = Math.max(1, Math.round((msgs[msgs.length - 1].sentAtMs - msgs[0].sentAtMs) / 86_400_000));
      throw new ToolError(
        `That range holds about ${Math.round(total / 1000)}k characters (${msgs.length.toLocaleString()} messages over ~${days} days), too large to summarise. Starting at its beginning, ${fit} would fit. For a dense chat like this, summarising is rarely the best way: use search_messages / search_meaning / run_sql for the facts you need, or get_events and get_entities for the overview.`,
      );
    }
    const llm = ctx.deps.llm;
    const focus = strArg(a.focus);
    const out: string[] = new Array(chunks.length);
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(4, chunks.length) }, async () => {
        while (next < chunks.length) {
          const i = next++;
          const r = await llm.completeJson(
            `Summarise this part of a private chat in at most 150 words. Keep concrete facts, names, plans, dates and who said what ("Me" is the account owner).${focus ? ` Pay particular attention to: ${focus}.` : ""} Reply as JSON: {"summary": string}.`,
            chunks[i].text,
          );
          await logUsage(ctx, "ask-summary", r.usage, llm);
          const s = (r.json as { summary?: unknown })?.summary;
          out[i] = typeof s === "string" && s.trim() ? s.trim() : "(no summary)";
        }
      }),
    );
    const lines = chunks.map((c, i) => {
      const first = c.messages[0];
      const last = c.messages[c.messages.length - 1];
      remember(ctx, { ...first }, { ...last });
      return `Part ${i + 1} (${stamp(first.sentAtMs)} → ${stamp(last.sentAtMs)}, ${c.messages.length} messages, #${first.id}…#${last.id}): ${out[i]}`;
    });
    return { text: `${rows.length.toLocaleString()} messages read in ${chunks.length} part(s). These are machine summaries: cite the anchor ids (#first or #last of a part) and use read_messages for exact wording.\n${lines.join("\n")}`, headline: `${rows.length.toLocaleString()} messages in ${chunks.length} parts` };
  },
};

export const TOOLS: Tool[] = [listConversations, overview, searchMessages, searchMeaning, readMessages, countMessages, findFullNames, runSql, getEvents, getEntities, summarizePeriod];
export const toolByName = new Map(TOOLS.map((t) => [t.def.name, t]));

/** A one-line view of the arguments, for the "steps" trail. */
export function describeArgs(args: Record<string, unknown>): string {
  return Object.entries(args)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${typeof v === "string" ? JSON.stringify(clip(v, 60)) : String(v)}`)
    .join(", ");
}
