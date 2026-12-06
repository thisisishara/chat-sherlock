import "server-only";
import { getEnv } from "./env";
import { getPool } from "./db";

export type Health =
  | { ok: true; postgres: string; pgvector: string | null; schema: string | null; storageDir: string }
  | { ok: false; error: string };

export async function checkHealth(): Promise<Health> {
  try {
    const pool = getPool();
    const v = await pool.query<{ v: string }>("select current_setting('server_version') as v");
    const ext = await pool.query<{ extversion: string }>("select extversion from pg_extension where extname = 'vector'");
    const mig = await pool
      .query<{ version: string }>("select version from schema_migrations order by version desc limit 1")
      .then((r) => r.rows[0]?.version ?? null)
      .catch(() => null);
    return { ok: true, postgres: v.rows[0].v, pgvector: ext.rows[0]?.extversion ?? null, schema: mig, storageDir: getEnv().LOCAL_STORAGE_DIR };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
