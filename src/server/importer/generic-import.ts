import "server-only";
import { readFile } from "node:fs/promises";
import type { ImportStats, ScanConversation, ScanResult } from "../db/schema";
import { setProgress } from "./common";
import { importConversation, refreshConversationStats, writeConversationImports } from "./commit";
import { parseGenericText, type GenericFile } from "./generic";
import { countExisting } from "./scan";
import { isMediaKind } from "./snapchat";

/** Generic files have no media and are bounded by MAX_UPLOAD_GB; read whole. */
async function load(filePath: string): Promise<GenericFile> {
  return parseGenericText(await readFile(filePath, "utf8"));
}

export async function scanGeneric(userId: string, importId: string, filePath: string): Promise<ScanResult> {
  await setProgress(userId, importId, { phase: "scan", done: 0, total: 0, label: "Reading conversations" });
  const file = await load(filePath);
  const conversations: ScanConversation[] = [];
  for (const conv of file.conversations) {
    const existing = conv.isGroup ? 0 : await countExisting(userId, conv.key, conv.messages.map((m) => m.contentHash));
    const total = conv.messages.length;
    conversations.push({
      key: conv.key,
      displayName: conv.displayName,
      messages: total,
      firstAt: total ? new Date(conv.messages[0].sentAtMs).toISOString() : null,
      lastAt: total ? new Date(conv.messages[total - 1].sentAtMs).toISOString() : null,
      mediaMessages: conv.messages.filter((m) => isMediaKind(m.kind)).length,
      linkedFiles: 0,
      newMessages: total - existing,
      existingMessages: existing,
      isGroup: conv.isGroup,
    });
  }
  conversations.sort((a, b) => b.messages - a.messages);
  return { meUsername: file.me, chatMediaFiles: 0, conversations };
}

export async function commitGeneric(userId: string, importId: string, filePath: string, selection: string[]): Promise<ImportStats> {
  const file = await load(filePath);
  const wanted = new Set(selection);
  const convIds = new Map<string, string>();
  const stats: ImportStats = { conversations: [], backfilledMedia: 0 };
  let processed = 0;
  for (const conv of file.conversations) {
    if (!wanted.has(conv.key) || conv.isGroup) continue;
    const r = await importConversation(userId, importId, conv, conv.displayName, processed);
    processed = r.processed;
    convIds.set(conv.key, r.conversationId);
    stats.conversations.push({ key: conv.key, newMessages: r.newMessages, existingMessages: r.existingMessages, newMedia: 0 });
  }
  await refreshConversationStats([...convIds.values()]);
  await writeConversationImports(userId, importId, stats, convIds);
  return stats;
}
