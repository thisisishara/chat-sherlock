import "server-only";
import { sql } from "drizzle-orm";
import { rm } from "node:fs/promises";
import { getDb, getPool } from "../db";
import { mediaAbsPath } from "../importer/storage";

export type ConversationSummary = {
  id: string;
  displayName: string;
  counterpartUsername: string;
  firstMessageAt: Date | null;
  lastMessageAt: Date | null;
  messageCount: number;
  mediaTotal: number;
  mediaMissing: number;
};

export async function listConversations(userId: string): Promise<ConversationSummary[]> {
  const res = await getDb().execute(sql`
    SELECT c.id, c.display_name, c.counterpart_username, c.first_message_at, c.last_message_at, c.message_count,
           COUNT(mm.snap_media_id)::int AS media_total,
           COUNT(mm.snap_media_id) FILTER (WHERE mm.media_id IS NULL)::int AS media_missing
    FROM conversations c
    LEFT JOIN messages m ON m.conversation_id = c.id AND m.user_id = ${userId}
    LEFT JOIN message_media mm ON mm.message_id = m.id AND mm.user_id = ${userId}
    WHERE c.user_id = ${userId}
    GROUP BY c.id
    ORDER BY c.last_message_at DESC NULLS LAST
  `);
  return res.rows.map((r) => ({
    id: String(r.id),
    displayName: String(r.display_name),
    counterpartUsername: String(r.counterpart_username),
    firstMessageAt: r.first_message_at ? new Date(r.first_message_at as string) : null,
    lastMessageAt: r.last_message_at ? new Date(r.last_message_at as string) : null,
    messageCount: Number(r.message_count),
    mediaTotal: Number(r.media_total),
    mediaMissing: Number(r.media_missing),
  }));
}

export type DeleteResult = { ok: true; messages: number; mediaFiles: number } | { ok: false; error: string };

/**
 * Permanently removes one chat and everything derived from it (messages, passages, events, entities, dossier, analysis
 * state; the schema cascades). Media rows and files that no remaining message references are removed too. The original
 * backup is untouched, so importing it again brings the chat back.
 */
export async function deleteConversation(userId: string, conversationId: string): Promise<DeleteResult> {
  const client = await getPool().connect();
  let paths: string[] = [];
  let messages = 0;
  try {
    await client.query("begin");
    const conv = await client.query("select message_count from conversations where id = $1 and user_id = $2 for update", [conversationId, userId]);
    if (!conv.rows[0]) {
      await client.query("rollback");
      return { ok: false, error: "Chat not found" };
    }
    const busy = await client.query("select 1 from analysis_state where conversation_id = $1 and status in ('queued','running')", [conversationId]);
    if (busy.rows.length) {
      await client.query("rollback");
      return { ok: false, error: "An analysis is running for this chat. Wait for it to finish, then delete." };
    }
    messages = Number(conv.rows[0].message_count);
    const linked = await client.query(
      "select distinct mm.media_id from message_media mm join messages m on m.id = mm.message_id where m.conversation_id = $1 and m.user_id = $2 and mm.media_id is not null",
      [conversationId, userId],
    );
    await client.query("delete from conversations where id = $1 and user_id = $2", [conversationId, userId]);
    const ids = linked.rows.map((r) => r.media_id);
    if (ids.length) {
      const orphan = await client.query(
        `delete from media md where md.user_id = $2 and md.id = any($1::uuid[])
           and not exists (select 1 from message_media x where x.media_id = md.id)
         returning storage_path`,
        [ids, userId],
      );
      paths = orphan.rows.map((r) => String(r.storage_path));
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback").catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
  // Files go after the commit: a failed unlink leaves a stray file, never a row pointing at nothing.
  await Promise.all(paths.map((p) => rm(mediaAbsPath(p), { force: true }).catch(() => undefined)));
  return { ok: true, messages, mediaFiles: paths.length };
}
