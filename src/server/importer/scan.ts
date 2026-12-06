import "server-only";
import { getPool } from "../db";
import type { ScanConversation, ScanResult } from "../db/schema";
import { isMediaKind, mediaIdFromFileName, normalizeConversation, readChatHistory, ExportFormatError } from "./snapchat";
import { Zip } from "./zip";
import { readFriendNames, setProgress } from "./common";

const CHAT_HISTORY = "json/chat_history.json";

/** Counts how many of these hashes already exist for the conversation. */
export async function countExisting(userId: string, key: string, hashes: Buffer[]): Promise<number> {
  const conv = await getPool().query<{ id: string }>("select id from conversations where user_id = $1 and key = $2", [userId, key]);
  if (!conv.rowCount) return 0;
  let n = 0;
  for (let i = 0; i < hashes.length; i += 5000) {
    const r = await getPool().query<{ n: string }>("select count(*) as n from messages where conversation_id = $1 and content_hash = any($2::bytea[])", [conv.rows[0].id, hashes.slice(i, i + 5000)]);
    n += Number(r.rows[0].n);
  }
  return n;
}

/** Reads the backup (no media), detects conversations and compares them with what is already stored. */
export async function scanBackup(userId: string, importId: string, zipPath: string): Promise<ScanResult> {
  const zip = await Zip.open(zipPath);
  try {
    const entry = zip.find(CHAT_HISTORY);
    if (!entry) throw new ExportFormatError(`This doesn't look like a Snapchat JSON export: ${CHAT_HISTORY} was not found. Request your data with the JSON format enabled.`);

    const stems = new Set<string>();
    for (const e of zip.entries) {
      if (!e.fileName.startsWith("chat_media/") || e.fileName.endsWith("/")) continue;
      const id = mediaIdFromFileName(e.fileName);
      if (id) stems.add(id);
    }
    const names = await readFriendNames(zip);

    await setProgress(userId, importId, { phase: "scan", done: 0, total: 0, label: "Reading conversations" });
    const conversations: ScanConversation[] = [];
    let me: string | null = null;

    for await (const { key, value } of readChatHistory(await zip.open(entry))) {
      const conv = normalizeConversation(key, value);
      me ??= conv.meUsername;
      const ids = new Set<string>();
      let mediaMessages = 0;
      for (const m of conv.messages) {
        if (isMediaKind(m.kind)) mediaMessages++;
        for (const id of m.mediaIds) ids.add(id);
      }
      const existing = conv.isGroup ? 0 : await countExisting(userId, key, conv.messages.map((m) => m.contentHash));
      const total = conv.messages.length;
      conversations.push({
        key,
        displayName: names.get(key.toLowerCase()) ?? key,
        messages: total,
        firstAt: total ? new Date(conv.messages[0].sentAtMs).toISOString() : null,
        lastAt: total ? new Date(conv.messages[total - 1].sentAtMs).toISOString() : null,
        mediaMessages,
        linkedFiles: [...ids].filter((id) => stems.has(id)).length,
        newMessages: total - existing,
        existingMessages: existing,
        isGroup: conv.isGroup,
      });
      await setProgress(userId, importId, { phase: "scan", done: conversations.length, total: 0, label: `${conversations.length} conversations scanned` });
    }
    if (conversations.length === 0) throw new ExportFormatError("chat_history.json contains no conversations.");
    conversations.sort((a, b) => b.messages - a.messages);
    return { meUsername: me, chatMediaFiles: stems.size, conversations };
  } finally {
    zip.close();
  }
}
