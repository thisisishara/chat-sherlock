import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "../db";

export type MessageMedia = { snapMediaId: string; mediaId: string | null; mime: string | null };
export type ChatMessage = {
  id: number;
  sentAtMs: number;
  senderIsMe: boolean;
  senderUsername: string;
  kind: string;
  mediaType: string;
  body: string | null;
  isSaved: boolean;
  media: MessageMedia[];
};

export type ConversationHeader = { id: string; displayName: string; counterpartUsername: string; messageCount: number };

export async function getConversation(userId: string, id: string): Promise<ConversationHeader | null> {
  const res = await getDb().execute(sql`
    SELECT id, display_name, counterpart_username, message_count FROM conversations
    WHERE id = ${id} AND user_id = ${userId}`);
  const r = res.rows[0];
  return r ? { id: String(r.id), displayName: String(r.display_name), counterpartUsername: String(r.counterpart_username), messageCount: Number(r.message_count) } : null;
}

function mapRows(rows: Record<string, unknown>[]): ChatMessage[] {
  return rows.map((r) => ({
    id: Number(r.id),
    sentAtMs: Number(r.sent_at_ms),
    senderIsMe: Boolean(r.sender_is_me),
    senderUsername: String(r.sender_username),
    kind: String(r.kind),
    mediaType: String(r.media_type),
    body: (r.body as string | null) ?? null,
    isSaved: Boolean(r.is_saved),
    media: (r.media as MessageMedia[] | null) ?? [],
  }));
}

// Media is aggregated per message in a lateral subquery; only the caller's own rows are ever touched.
const SELECT = (userId: string) => sql`
  SELECT m.id, m.sent_at_ms, m.sender_is_me, m.sender_username, m.kind, m.media_type, m.body, m.is_saved,
    COALESCE((SELECT json_agg(json_build_object('snapMediaId', mm.snap_media_id, 'mediaId', mm.media_id, 'mime', md.mime) ORDER BY mm.snap_media_id)
              FROM message_media mm LEFT JOIN media md ON md.id = mm.media_id AND md.user_id = ${userId}
              WHERE mm.message_id = m.id AND mm.user_id = ${userId}), '[]'::json) AS media
  FROM messages m`;

export type Page = { messages: ChatMessage[]; hasOlder: boolean; hasNewer: boolean };

/** Latest messages, or the page before a cursor, or a window around one message. Always oldest → newest. */
export async function listMessages(
  userId: string,
  conversationId: string,
  opts: { before?: { ms: number; id: number }; around?: number; after?: { ms: number; id: number }; first?: boolean; limit?: number } = {},
): Promise<Page> {
  const limit = opts.limit ?? 100;
  const db = getDb();
  const scope = sql`m.user_id = ${userId} AND m.conversation_id = ${conversationId}`;
  let rows: Record<string, unknown>[];
  if (opts.around !== undefined) {
    const half = Math.floor(limit / 2);
    const anchor = (await db.execute(sql`SELECT sent_at_ms, id FROM messages m WHERE ${scope} AND m.id = ${opts.around}`)).rows[0];
    if (!anchor) return { messages: [], hasOlder: false, hasNewer: false };
    const a = { ms: Number(anchor.sent_at_ms), id: Number(anchor.id) };
    const older = (await db.execute(sql`${SELECT(userId)} WHERE ${scope} AND (m.sent_at_ms, m.id) <= (${a.ms}, ${a.id}) ORDER BY m.sent_at_ms DESC, m.id DESC LIMIT ${half + 2}`)).rows;
    const newer = (await db.execute(sql`${SELECT(userId)} WHERE ${scope} AND (m.sent_at_ms, m.id) > (${a.ms}, ${a.id}) ORDER BY m.sent_at_ms, m.id LIMIT ${half + 1}`)).rows;
    rows = [...older.slice(0, half + 1).reverse(), ...newer.slice(0, half)];
    return { messages: mapRows(rows), hasOlder: older.length > half + 1, hasNewer: newer.length > half };
  }
  if (opts.first) {
    // The very beginning of the chat (the "Oldest" jump).
    const r = (await db.execute(sql`${SELECT(userId)} WHERE ${scope} ORDER BY m.sent_at_ms, m.id LIMIT ${limit + 1}`)).rows;
    return { messages: mapRows(r.slice(0, limit)), hasOlder: false, hasNewer: r.length > limit };
  }
  if (opts.after) {
    const r = (await db.execute(sql`${SELECT(userId)} WHERE ${scope} AND (m.sent_at_ms, m.id) > (${opts.after.ms}, ${opts.after.id}) ORDER BY m.sent_at_ms, m.id LIMIT ${limit + 1}`)).rows;
    return { messages: mapRows(r.slice(0, limit)), hasOlder: true, hasNewer: r.length > limit };
  }
  const cursor = opts.before ? sql`AND (m.sent_at_ms, m.id) < (${opts.before.ms}, ${opts.before.id})` : sql``;
  const r = (await db.execute(sql`${SELECT(userId)} WHERE ${scope} ${cursor} ORDER BY m.sent_at_ms DESC, m.id DESC LIMIT ${limit + 1}`)).rows;
  return { messages: mapRows(r.slice(0, limit).reverse()), hasOlder: r.length > limit, hasNewer: !!opts.before };
}

export type SemanticHit = { windowId: number; conversationId: string; conversationName: string; startMs: number; endMs: number; text: string; messageIds: number[]; distance: number };

/** Nearest windows to a query embedding. Only the caller's own, already-embedded windows are searched. */
export async function semanticSearch(userId: string, queryVector: number[], opts: { conversationId?: string; limit?: number } = {}): Promise<SemanticHit[]> {
  const scope = opts.conversationId ? sql`AND w.conversation_id = ${opts.conversationId}` : sql``;
  const v = `[${queryVector.join(",")}]`;
  const res = await getDb().execute(sql`
    SELECT w.id, w.conversation_id, c.display_name, w.start_ms, w.end_ms, w.text, w.message_ids, (w.embedding <=> ${v}::vector) AS distance
    FROM windows w JOIN conversations c ON c.id = w.conversation_id AND c.user_id = ${userId}
    WHERE w.user_id = ${userId} AND w.embedding IS NOT NULL ${scope}
    ORDER BY w.embedding <=> ${v}::vector LIMIT ${opts.limit ?? 20}`);
  return res.rows.map((r) => ({
    windowId: Number(r.id),
    conversationId: String(r.conversation_id),
    conversationName: String(r.display_name),
    startMs: Number(r.start_ms),
    endMs: Number(r.end_ms),
    text: String(r.text),
    messageIds: (r.message_ids as (string | number)[]).map(Number),
    distance: Number(r.distance),
  }));
}

export type MediaKind = "all" | "image" | "video" | "audio";
export type GalleryItem = { mediaId: string; mime: string; messageId: number; sentAtMs: number; senderIsMe: boolean; cursor: string };
export type GalleryCounts = { image: number; video: number; audio: number; other: number; missing: number };

/** Every media file linked to messages of one conversation, newest first. Keyset-paged by `cursor`. */
export async function listConversationMedia(
  userId: string,
  conversationId: string,
  opts: { kind?: MediaKind; cursor?: string; limit?: number } = {},
): Promise<{ items: GalleryItem[]; hasMore: boolean }> {
  const limit = opts.limit ?? 60;
  const kind = opts.kind && opts.kind !== "all" ? sql`AND md.mime LIKE ${`${opts.kind}/%`}` : sql``;
  const m = /^(\d{1,16})_(\d{1,16})_([0-9a-f-]{36})$/.exec(opts.cursor ?? "");
  const after = m ? sql`AND (m.sent_at_ms, m.id, md.id::text) < (${Number(m[1])}, ${Number(m[2])}, ${m[3]})` : sql``;
  const res = await getDb().execute(sql`
    SELECT md.id AS media_id, md.mime, m.id AS message_id, m.sent_at_ms, m.sender_is_me
    FROM message_media mm
    JOIN messages m ON m.id = mm.message_id AND m.user_id = ${userId} AND m.conversation_id = ${conversationId}
    JOIN media md ON md.id = mm.media_id AND md.user_id = ${userId}
    WHERE mm.user_id = ${userId} ${kind} ${after}
    ORDER BY m.sent_at_ms DESC, m.id DESC, md.id::text DESC
    LIMIT ${limit + 1}`);
  const items = res.rows.slice(0, limit).map((r) => ({
    mediaId: String(r.media_id),
    mime: String(r.mime),
    messageId: Number(r.message_id),
    sentAtMs: Number(r.sent_at_ms),
    senderIsMe: Boolean(r.sender_is_me),
    cursor: `${Number(r.sent_at_ms)}_${Number(r.message_id)}_${String(r.media_id)}`,
  }));
  return { items, hasMore: res.rows.length > limit };
}

export async function galleryCounts(userId: string, conversationId: string): Promise<GalleryCounts> {
  const res = await getDb().execute(sql`
    SELECT
      COUNT(*) FILTER (WHERE md.mime LIKE 'image/%')::int AS image,
      COUNT(*) FILTER (WHERE md.mime LIKE 'video/%')::int AS video,
      COUNT(*) FILTER (WHERE md.mime LIKE 'audio/%')::int AS audio,
      COUNT(*) FILTER (WHERE md.id IS NOT NULL AND md.mime NOT SIMILAR TO '(image|video|audio)/%')::int AS other,
      COUNT(*) FILTER (WHERE mm.media_id IS NULL)::int AS missing
    FROM message_media mm
    JOIN messages m ON m.id = mm.message_id AND m.user_id = ${userId} AND m.conversation_id = ${conversationId}
    LEFT JOIN media md ON md.id = mm.media_id AND md.user_id = ${userId}
    WHERE mm.user_id = ${userId}`);
  const r = res.rows[0] ?? {};
  return { image: Number(r.image ?? 0), video: Number(r.video ?? 0), audio: Number(r.audio ?? 0), other: Number(r.other ?? 0), missing: Number(r.missing ?? 0) };
}
