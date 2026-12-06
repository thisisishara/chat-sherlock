import "server-only";
import { and, eq } from "drizzle-orm";
import { rm } from "node:fs/promises";
import { getDb } from "../db";
import { imports } from "../db/schema";
import type { Job } from "../jobs/queue";
import { commitBackup } from "./commit";
import { scanBackup } from "./scan";
import { stagingDir } from "./storage";

async function load(job: Job) {
  const importId = String(job.payload.importId);
  const [imp] = await getDb().select().from(imports).where(and(eq(imports.id, importId), eq(imports.userId, job.userId))).limit(1);
  if (!imp) throw new Error("import no longer exists");
  return imp;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function handleScan(job: Job) {
  const imp = await load(job);
  try {
    if (!imp.filePath) throw new Error("backup file is gone");
    const scan = await scanBackup(imp.userId, imp.id, imp.filePath);
    await getDb().update(imports).set({ scan, status: "scanned", error: null, progress: null, updatedAt: new Date() }).where(eq(imports.id, imp.id));
  } catch (e) {
    await getDb().update(imports).set({ status: "failed", error: message(e), updatedAt: new Date() }).where(eq(imports.id, imp.id));
    throw e;
  }
}

export async function handleCommit(job: Job) {
  const imp = await load(job);
  try {
    if (!imp.filePath || !imp.selection) throw new Error("nothing to import");
    const stats = await commitBackup(imp.userId, imp.id, imp.filePath, imp.selection);
    const cleanUp = imp.source === "upload";
    await getDb()
      .update(imports)
      .set({ status: "completed", stats, error: null, progress: null, completedAt: new Date(), updatedAt: new Date(), ...(cleanUp ? { filePath: null } : {}) })
      .where(eq(imports.id, imp.id));
    if (cleanUp) await rm(stagingDir(imp.id), { recursive: true, force: true });
  } catch (e) {
    await getDb().update(imports).set({ status: "failed", error: message(e), updatedAt: new Date() }).where(eq(imports.id, imp.id));
    throw e;
  }
}
