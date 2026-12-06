import "server-only";
import type { Pool } from "pg";
import { getPool } from "../db";

/**
 * Minimal Postgres job queue (FOR UPDATE SKIP LOCKED). One worker process polls it.
 * Jobs are idempotent; a crashed worker's running jobs are re-queued on startup.
 */
export type JobKind = "import.scan" | "import.commit" | "analysis.run";

export type Job = { id: number; userId: string; kind: JobKind; payload: Record<string, unknown>; attempts: number };

export async function enqueue(userId: string, kind: JobKind, payload: Record<string, unknown>, pool: Pool = getPool()): Promise<number> {
  const r = await pool.query<{ id: string }>("insert into jobs (user_id, kind, payload) values ($1, $2, $3) returning id", [userId, kind, payload]);
  return Number(r.rows[0].id);
}

export async function claimNext(pool: Pool = getPool()): Promise<Job | null> {
  const r = await pool.query(
    `update jobs set status = 'running', started_at = now(), attempts = attempts + 1
     where id = (select id from jobs where status = 'queued' and run_at <= now() order by run_at, id for update skip locked limit 1)
     returning id, user_id, kind, payload, attempts`,
  );
  const row = r.rows[0];
  return row ? { id: Number(row.id), userId: row.user_id, kind: row.kind, payload: row.payload, attempts: row.attempts } : null;
}

export async function finishJob(id: number, error: string | null, pool: Pool = getPool()) {
  await pool.query("update jobs set status = $2, error = $3, finished_at = now() where id = $1", [id, error ? "failed" : "done", error]);
}

export async function requeueStaleJobs(pool: Pool = getPool()): Promise<number> {
  const r = await pool.query("update jobs set status = 'queued' where status = 'running'");
  return r.rowCount ?? 0;
}
