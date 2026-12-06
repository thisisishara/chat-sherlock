import "server-only";
import type { Pool, PoolClient } from "pg";
import { getPool } from "../db";

export type MergePreview = {
  source: { id: string; displayName: string; messageCount: number; me: string | null; other: string };
  target: { id: string; displayName: string; messageCount: number; me: string | null; other: string };
};

export type MergeResult = { ok: true; moved: number; duplicates: number; backlog: number } | { ok: false; error: string };

const UUID = /^[0-9a-f-]{36}$/;

type Side = MergePreview["source"];

async function side(q: Pool | PoolClient, userId: string, id: string): Promise<Side | null> {
  const c = await q.query("select id, display_name, message_count, counterpart_username from conversations where id = $1 and user_id = $2", [id, userId]);
  if (!c.rows[0]) return null;
  const me = await q.query("select sender_username from messages where conversation_id = $1 and user_id = $2 and sender_is_me limit 1", [id, userId]);
  return { id, displayName: c.rows[0].display_name, messageCount: Number(c.rows[0].message_count), me: me.rows[0]?.sender_username ?? null, other: c.rows[0].counterpart_username };
}

/** What a merge would do: both chats with the sender names that will be rewritten. */
export async function previewMerge(userId: string, sourceId: string, targetId: string): Promise<MergePreview | null> {
  if (!UUID.test(sourceId) || !UUID.test(targetId) || sourceId === targetId) return null;
  const pool = getPool();
  const [source, target] = await Promise.all([side(pool, userId, sourceId), side(pool, userId, targetId)]);
  return source && target ? { source, target } : null;
}

/**
 * Moves every message of `sourceId` into `targetId`, then deletes the source chat.
 *
 * - Sender names are rewritten to the target's (you = the target's "me" name, them = its counterpart), so one chat has
 *   one pair of names. Message ids are kept, so Ask citations and links still work.
 * - The source's import key (and any keys already aliased to it) become aliases of the target: importing the source's
 *   export again adds to the target and dedupes against the moved messages.
 * - Messages identical to one already in the target (same content hash) are dropped rather than duplicated.
 * - The source's own analysis (passages, events, people, dossier) is discarded; moved messages the target's analysis
 *   has not covered yet are queued for its next run (`backlog_message_ids`).
 * - Ask threads scoped to the source, and their saved sources, are re-pointed at the target.
 */
export async function mergeConversation(userId: string, sourceId: string, targetId: string): Promise<MergeResult> {
  if (!UUID.test(sourceId) || !UUID.test(targetId)) return { ok: false, error: "Bad request" };
  if (sourceId === targetId) return { ok: false, error: "Pick a different chat to merge into." };
  const client = await getPool().connect();
  try {
    await client.query("begin");
    // Lock both rows in a fixed order so two merges can't deadlock.
    const locked = await client.query("select id, key from conversations where user_id = $1 and id = any($2::uuid[]) order by id for update", [userId, [sourceId, targetId]]);
    if (locked.rows.length !== 2) {
      await client.query("rollback");
      return { ok: false, error: "Chat not found" };
    }
    const busy = await client.query("select 1 from analysis_state where conversation_id = any($1::uuid[]) and status in ('queued','running')", [[sourceId, targetId]]);
    if (busy.rows.length) {
      await client.query("rollback");
      return { ok: false, error: "An analysis is running for one of these chats. Wait for it to finish, then merge." };
    }
    const target = (await side(client, userId, targetId))!;
    const sourceKey: string = locked.rows.find((r) => r.id === sourceId).key;

    // Same content already in the target: drop the source copy (message_media rows cascade).
    const dup = await client.query(
      `delete from messages s where s.conversation_id = $1 and s.user_id = $3
         and exists (select 1 from messages t where t.conversation_id = $2 and t.content_hash = s.content_hash)`,
      [sourceId, targetId, userId],
    );

    const moved = await client.query<{ id: string }>(
      `update messages set conversation_id = $2,
         sender_username = case when sender_is_me then coalesce($4, sender_username) else $5 end
       where conversation_id = $1 and user_id = $3 returning id`,
      [sourceId, targetId, userId, target.me, target.other],
    );
    const movedIds = moved.rows.map((r) => Number(r.id));

    // Ids at or below the target's watermark would never be windowed by the incremental run: queue them.
    const st = await client.query("select watermark_message_id from analysis_state where conversation_id = $1", [targetId]);
    const watermark = Number(st.rows[0]?.watermark_message_id ?? 0);
    const backlog = movedIds.filter((id) => id <= watermark);
    if (backlog.length) {
      await client.query(
        "update analysis_state set backlog_message_ids = (select array(select distinct unnest(backlog_message_ids || $2::bigint[]))), updated_at = now() where conversation_id = $1",
        [targetId, backlog],
      );
    }

    // Import history follows the messages.
    await client.query(
      `insert into conversation_imports (import_id, conversation_id, user_id, new_messages, existing_messages, new_media)
       select import_id, $2, user_id, new_messages, existing_messages, new_media from conversation_imports where conversation_id = $1 and user_id = $3
       on conflict (import_id, conversation_id) do update set new_messages = conversation_imports.new_messages + excluded.new_messages,
         existing_messages = conversation_imports.existing_messages + excluded.existing_messages, new_media = conversation_imports.new_media + excluded.new_media`,
      [sourceId, targetId, userId],
    );

    // Future imports of the source (and of anything already merged into it) land in the target.
    await client.query("update conversation_aliases set conversation_id = $2 where conversation_id = $1 and user_id = $3", [sourceId, targetId, userId]);
    await client.query(
      "insert into conversation_aliases (user_id, key, conversation_id) values ($1, $2, $3) on conflict (user_id, key) do update set conversation_id = excluded.conversation_id",
      [userId, sourceKey, targetId],
    );

    // Ask threads keep working: scopes and saved source cards point at the target.
    for (const table of ["ask_threads", "ask_messages"]) {
      await client.query(
        `update ${table} set scope = jsonb_set(scope, '{conversationId}', to_jsonb($2::text))
         where user_id = $3 and scope ->> 'conversationId' = $1`,
        [sourceId, targetId, userId],
      );
    }
    await client.query(
      `update ask_messages set sources = (
         select coalesce(jsonb_agg(case when s ->> 'conversationId' = $1 then jsonb_set(s, '{conversationId}', to_jsonb($2::text)) else s end order by i), '[]'::jsonb)
         from jsonb_array_elements(sources) with ordinality as x(s, i))
       where user_id = $3 and sources @> jsonb_build_array(jsonb_build_object('conversationId', $1::text))`,
      [sourceId, targetId, userId],
    );

    // The source is now empty; deleting it cascades its own analysis rows.
    await client.query("delete from conversations where id = $1 and user_id = $2", [sourceId, userId]);
    await client.query(
      `update conversations c set message_count = s.n, first_message_at = s.f, last_message_at = s.l
       from (select count(*) as n, min(sent_at) as f, max(sent_at) as l from messages where conversation_id = $1) s
       where c.id = $1`,
      [targetId],
    );
    await client.query("commit");
    return { ok: true, moved: movedIds.length, duplicates: dup.rowCount ?? 0, backlog: backlog.length };
  } catch (e) {
    await client.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

export type MergeTarget = { id: string; displayName: string; counterpartUsername: string; messageCount: number };

/** Chats `sourceId` could be merged into (cheap: no message joins). */
export async function listMergeTargets(userId: string, sourceId: string): Promise<MergeTarget[]> {
  const r = await getPool().query(
    "select id, display_name, counterpart_username, message_count from conversations where user_id = $1 and id <> $2 order by last_message_at desc nulls last",
    [userId, sourceId],
  );
  return r.rows.map((x) => ({ id: x.id, displayName: x.display_name, counterpartUsername: x.counterpart_username, messageCount: Number(x.message_count) }));
}
