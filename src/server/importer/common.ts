import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "../db";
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
