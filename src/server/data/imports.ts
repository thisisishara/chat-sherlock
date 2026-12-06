import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { getDb } from "../db";
import { imports } from "../db/schema";
import { enqueue } from "../jobs/queue";
import { inboxDir, stagingDir } from "../importer/storage";
import { platformForFile, type Platform } from "@/lib/platforms";

export type Import = typeof imports.$inferSelect;

export async function createImport(userId: string, p: { filename: string; source: "upload" | "inbox"; platform?: Platform; filePath: string | null; sizeBytes: number | null; status: Import["status"] }) {
  const [row] = await getDb().insert(imports).values({ userId, ...p }).returning();
  return row;
}

export async function getImport(userId: string, id: string): Promise<Import | null> {
  const [row] = await getDb().select().from(imports).where(and(eq(imports.id, id), eq(imports.userId, userId))).limit(1);
  return row ?? null;
}

export async function listImports(userId: string): Promise<Import[]> {
  return getDb().select().from(imports).where(eq(imports.userId, userId)).orderBy(desc(imports.createdAt)).limit(50);
}

export async function queueScan(userId: string, id: string) {
  const imp = await getImport(userId, id);
  if (!imp || !imp.filePath) throw new Error("Import not found");
  await getDb().update(imports).set({ status: "scanning", error: null, progress: { phase: "queued", done: 0, total: 0 }, updatedAt: new Date() }).where(and(eq(imports.id, id), eq(imports.userId, userId)));
  await enqueue(userId, "import.scan", { importId: id });
}

/** Save the user's choice and start the commit job. Group chats can never be selected. */
export async function queueCommit(userId: string, id: string, keys: string[]) {
  const imp = await getImport(userId, id);
  if (!imp || !imp.scan) throw new Error("Import not found or not scanned yet");
  if (imp.status !== "scanned" && imp.status !== "failed") throw new Error(`Import is ${imp.status}`);
  const allowed = new Set(imp.scan.conversations.filter((c) => !c.isGroup).map((c) => c.key));
  const selection = [...new Set(keys)].filter((k) => allowed.has(k));
  if (selection.length === 0) throw new Error("Select at least one conversation");
  await getDb()
    .update(imports)
    .set({ status: "importing", selection, error: null, progress: { phase: "queued", done: 0, total: 0 }, updatedAt: new Date() })
    .where(and(eq(imports.id, id), eq(imports.userId, userId)));
  await enqueue(userId, "import.commit", { importId: id });
}

export async function discardImport(userId: string, id: string) {
  const imp = await getImport(userId, id);
  if (!imp) return;
  if (imp.status === "scanning" || imp.status === "importing") throw new Error("Import is running");
  if (imp.source === "upload") await rm(stagingDir(imp.id), { recursive: true, force: true });
  await getDb().delete(imports).where(and(eq(imports.id, id), eq(imports.userId, userId)));
}

export type InboxFile = { name: string; sizeBytes: number; modifiedAt: Date; platform: Platform };

/** Importable files (.zip = Snapchat, .json = generic) sitting in LOCAL_INBOX_DIR (read-only; never copied). */
export async function listInboxFiles(): Promise<InboxFile[]> {
  const dir = inboxDir();
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: InboxFile[] = [];
  for (const name of names) {
    const platform = platformForFile(name);
    if (!platform) continue;
    const s = await stat(path.join(dir, name)).catch(() => null);
    if (s?.isFile()) out.push({ name, sizeBytes: s.size, modifiedAt: s.mtime, platform });
  }
  return out.sort((a, b) => b.modifiedAt.getTime() - a.modifiedAt.getTime());
}

/** Registers an inbox file as an import and starts scanning it in place. */
export async function importFromInbox(userId: string, name: string) {
  const platform = platformForFile(name);
  if (name !== path.basename(name) || !platform) throw new Error("Invalid file name");
  const abs = path.join(inboxDir(), name);
  const s = await stat(abs).catch(() => null);
  if (!s?.isFile()) throw new Error("File not found in the inbox");
  const imp = await createImport(userId, { filename: name, source: "inbox", platform, filePath: abs, sizeBytes: s.size, status: "uploaded" });
  await queueScan(userId, imp.id);
  return imp;
}
