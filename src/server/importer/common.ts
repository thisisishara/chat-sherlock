import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, getPool } from "../db";
import { imports, type Progress } from "../db/schema";
import type { Zip } from "./zip";

const lastWrite = new Map<string, number>();

/** Progress writes are throttled to ~2/s per import (phase changes always go through). */
export async function setProgress(userId: string, importId: string, progress: Progress) {
  const now = Date.now();
  const last = lastWrite.get(importId) ?? 0;
  if (progress.done > 0 && progress.done !== progress.total && now - last < 500) return;
  lastWrite.set(importId, now);
  await getDb().update(imports).set({ progress, updatedAt: new Date() }).where(and(eq(imports.id, importId), eq(imports.userId, userId)));
}

/**
 * The stored conversation an import key belongs to: the chat with that key, or the chat it was merged into
 * (conversation_aliases). Null when it has never been imported.
 */
export async function resolveConversationKey(userId: string, key: string): Promise<{ id: string; aliased: boolean } | null> {
  const r = await getPool().query<{ id: string; aliased: boolean }>(
    `select id, false as aliased from conversations where user_id = $1 and key = $2
     union all
     select conversation_id, true from conversation_aliases where user_id = $1 and key = $2
     limit 1`,
    [userId, key],
  );
  return r.rows[0] ?? null;
}

/** username (lower-case) -> display name, from json/friends.json. Best effort. */
export async function readFriendNames(zip: Zip): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  try {
    const text = await zip.readText("json/friends.json");
    if (!text) return map;
    const data = JSON.parse(text) as Record<string, unknown>;
    for (const list of Object.values(data)) {
      if (!Array.isArray(list)) continue;
      for (const f of list as Record<string, unknown>[]) {
        const u = f?.["Username"];
        const n = f?.["Display Name"];
        if (typeof u === "string" && typeof n === "string" && n.trim() && !map.has(u.toLowerCase())) map.set(u.toLowerCase(), n.trim());
      }
    }
  } catch {
    // names are optional
  }
  return map;
}
