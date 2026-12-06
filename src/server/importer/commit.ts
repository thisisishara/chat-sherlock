import "server-only";
import { getPool } from "../db";
import type { ImportStats } from "../db/schema";
import { readFriendNames, resolveConversationKey, setProgress } from "./common";
import { extOf, mimeForExt, storeMedia } from "./storage";
import { mediaIdFromFileName, normalizeConversation, readChatHistory, type NormalizedConversation, type NormalizedMessage } from "./snapchat";
import { Zip, type ZipEntry } from "./zip";

const BATCH = 2000;

export async function insertMessages(userId: string, conversationId: string, importId: string, batch: NormalizedMessage[]) {
  const r = await getPool().query<{ id: string; content_hash: Buffer; inserted: boolean }>(
    `insert into messages (user_id, conversation_id, sent_at, sent_at_ms, sender_is_me, sender_username, kind, media_type, body, is_saved, content_hash, first_import_id)
     select $1::uuid, $2::uuid, to_timestamp(t.ms / 1000.0), t.ms, t.me, t.sender, t.kind, t.mtype, t.body, t.saved, t.hash, $3::uuid
     from unnest($4::bigint[], $5::bool[], $6::text[], $7::text[], $8::text[], $9::text[], $10::bool[], $11::bytea[]) as t(ms, me, sender, kind, mtype, body, saved, hash)
     on conflict (conversation_id, content_hash) do update set is_saved = messages.is_saved or excluded.is_saved
     returning id, content_hash, (xmax = 0) as inserted`,
    [
      userId,
      conversationId,
      importId,
      batch.map((m) => m.sentAtMs),
      batch.map((m) => m.senderIsMe),
      batch.map((m) => m.senderUsername),
      batch.map((m) => m.kind),
      batch.map((m) => m.mediaType),
      batch.map((m) => m.body),
      batch.map((m) => m.isSaved),
      batch.map((m) => m.contentHash),
    ],
  );

  // Attach media references (also for messages that already existed: a newer backup may add ids).
  const byHash = new Map(batch.map((m) => [m.contentHash.toString("hex"), m]));
  const ids: number[] = [];
  const snaps: string[] = [];
  let inserted = 0;
  for (const row of r.rows) {
    if (row.inserted) inserted++;
    for (const snap of byHash.get(row.content_hash.toString("hex"))?.mediaIds ?? []) {
      ids.push(Number(row.id));
      snaps.push(snap);
    }
  }
  if (ids.length) {
    await getPool().query(
      `insert into message_media (message_id, snap_media_id, user_id)
       select t.m, t.s, $1::uuid from unnest($2::bigint[], $3::text[]) as t(m, s) on conflict do nothing`,
      [userId, ids, snaps],
    );
  }
  return { inserted, existing: r.rows.length - inserted };
}

/**
 * Upserts one normalized conversation and inserts its messages in batches.
 * Shared by every platform adapter. `processed` is the running message count for progress.
 */
export async function importConversation(userId: string, importId: string, conv: NormalizedConversation, displayName: string, processed: number) {
  const existing = await resolveConversationKey(userId, conv.key);
  let conversationId: string;
  if (existing?.aliased) {
    // Merged into another chat: add there, under that chat's names, and leave its title alone.
    conversationId = existing.id;
    const names = await getPool().query<{ other: string; me: string | null }>(
      `select c.counterpart_username as other,
              (select sender_username from messages where conversation_id = c.id and sender_is_me limit 1) as me
       from conversations c where c.id = $1`,
      [conversationId],
    );
    const { me, other } = names.rows[0];
    conv = { ...conv, messages: conv.messages.map((m) => ({ ...m, senderUsername: m.senderIsMe ? (me ?? m.senderUsername) : other })) };
  } else {
    const counterpart = conv.messages.find((m) => !m.senderIsMe)?.senderUsername ?? conv.key;
    const c = await getPool().query<{ id: string }>(
      `insert into conversations (user_id, key, display_name, counterpart_username) values ($1, $2, $3, $4)
       on conflict (user_id, key) do update set display_name = excluded.display_name returning id`,
      [userId, conv.key, displayName, counterpart],
    );
    conversationId = c.rows[0].id;
  }
  let newMessages = 0;
  let existingMessages = 0;
  for (let i = 0; i < conv.messages.length; i += BATCH) {
    const r = await insertMessages(userId, conversationId, importId, conv.messages.slice(i, i + BATCH));
    newMessages += r.inserted;
    existingMessages += r.existing;
    processed += Math.min(BATCH, conv.messages.length - i);
    await setProgress(userId, importId, { phase: "messages", done: processed, total: 0, label: `${conv.messages.length.toLocaleString()} messages in a conversation, ${processed.toLocaleString()} processed` });
  }
  return { conversationId, newMessages, existingMessages, processed };
}

export async function refreshConversationStats(conversationIds: string[]) {
  if (!conversationIds.length) return;
  await getPool().query(
    `update conversations c set message_count = s.n, first_message_at = s.f, last_message_at = s.l
     from (select conversation_id, count(*) as n, min(sent_at) as f, max(sent_at) as l from messages where conversation_id = any($1::uuid[]) group by 1) s
     where c.id = s.conversation_id`,
    [conversationIds],
  );
}

export async function writeConversationImports(userId: string, importId: string, stats: ImportStats, convIds: Map<string, string>) {
  for (const s of stats.conversations) {
    const id = convIds.get(s.key)!;
    await getPool().query(
      `insert into conversation_imports (import_id, conversation_id, user_id, new_messages, existing_messages, new_media)
       values ($1, $2, $3, $4, $5, $6) on conflict (import_id, conversation_id) do update
       set new_messages = excluded.new_messages, existing_messages = excluded.existing_messages, new_media = excluded.new_media`,
      [importId, id, userId, s.newMessages, s.existingMessages, s.newMedia],
    );
  }
}

/**
 * Imports the selected conversations, then copies every media file this backup contains that some
 * message is waiting for (including messages imported by earlier backups = back-fill).
 * Idempotent: running it again changes nothing.
 */
export async function commitBackup(userId: string, importId: string, zipPath: string, selection: string[]): Promise<ImportStats> {
  const pool = getPool();
  const zip = await Zip.open(zipPath);
  try {
    const entry = zip.find("json/chat_history.json");
    if (!entry) throw new Error("json/chat_history.json not found in the backup");

    const mediaEntries = new Map<string, ZipEntry>();
    for (const e of zip.entries) {
      if (!e.fileName.startsWith("chat_media/") || e.fileName.endsWith("/")) continue;
      const id = mediaIdFromFileName(e.fileName);
      if (id && !mediaEntries.has(id)) mediaEntries.set(id, e);
    }
    const names = await readFriendNames(zip);
    const wanted = new Set(selection);
    const convIds = new Map<string, string>(); // key -> conversation id
    const stats: ImportStats = { conversations: [], backfilledMedia: 0 };

    // ---- messages ----
    let processed = 0;
    for await (const { key, value } of readChatHistory(await zip.open(entry))) {
      if (!wanted.has(key)) continue;
      const conv = normalizeConversation(key, value);
      if (conv.isGroup) continue;

      const r = await importConversation(userId, importId, conv, names.get(key.toLowerCase()) ?? key, processed);
      processed = r.processed;
      convIds.set(key, r.conversationId);
      stats.conversations.push({ key, newMessages: r.newMessages, existingMessages: r.existingMessages, newMedia: 0 });
    }

    await refreshConversationStats([...convIds.values()]);

    // ---- media ----
    const waiting = (await pool.query<{ snap_media_id: string }>("select distinct snap_media_id from message_media where user_id = $1 and media_id is null", [userId])).rows
      .map((r) => r.snap_media_id)
      .filter((id) => mediaEntries.has(id));

    const linkedMessageIds: number[] = [];
    let done = 0;
    for (const snapId of waiting) {
      const e = mediaEntries.get(snapId)!;
      const ext = extOf(e.fileName);
      const stored = await storeMedia(userId, await zip.open(e), ext);
      const m = await pool.query<{ id: string }>(
        `insert into media (user_id, sha256, mime, ext, bytes, storage_path, original_name, first_import_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8)
         on conflict (user_id, sha256) do update set sha256 = excluded.sha256 returning id`,
        [userId, stored.sha256, mimeForExt(ext), ext, stored.bytes, stored.relativePath, e.fileName.split("/").pop(), importId],
      );
      const u = await pool.query<{ message_id: string }>(
        "update message_media set media_id = $3 where user_id = $1 and snap_media_id = $2 and media_id is null returning message_id",
        [userId, snapId, m.rows[0].id],
      );
      linkedMessageIds.push(...u.rows.map((r) => Number(r.message_id)));
      done++;
      await setProgress(userId, importId, { phase: "media", done, total: waiting.length, label: `${done} of ${waiting.length} media files` });
    }

    if (linkedMessageIds.length) {
      const perConv = await pool.query<{ conversation_id: string; n: string }>(
        "select conversation_id, count(*) as n from messages where id = any($1::bigint[]) group by 1",
        [linkedMessageIds],
      );
      const keyById = new Map([...convIds].map(([k, id]) => [id, k]));
      for (const row of perConv.rows) {
        const key = keyById.get(row.conversation_id);
        const s = key ? stats.conversations.find((c) => c.key === key) : undefined;
        if (s) s.newMedia = Number(row.n);
        else stats.backfilledMedia += Number(row.n);
      }
    }

    await writeConversationImports(userId, importId, stats, convIds);
    return stats;
  } finally {
    zip.close();
  }
}
