import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";

/**
 * Forward-only SQL migrator (no framework imports so scripts and tests can use it).
 * Applies *.sql in filename order, each in a transaction, recording a sha256 checksum.
 */
export async function runMigrations(pool: Pool, dir: string, log: (m: string) => void = () => {}): Promise<number> {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock(727274)");
    await client.query(`
      create table if not exists schema_migrations (
        version    text primary key,
        checksum   text not null,
        applied_at timestamptz not null default now()
      )`);
    const applied = new Map(
      (await client.query<{ version: string; checksum: string }>("select version, checksum from schema_migrations")).rows.map(
        (r) => [r.version, r.checksum],
      ),
    );
    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    let ran = 0;
    for (const file of files) {
      const sql = await readFile(path.join(dir, file), "utf8");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const prev = applied.get(file);
      if (prev) {
        if (prev !== checksum) throw new Error(`Migration ${file} was modified after being applied. Add a new migration instead.`);
        continue;
      }
      log(`applying ${file}`);
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into schema_migrations (version, checksum) values ($1, $2)", [file, checksum]);
        await client.query("commit");
        ran++;
      } catch (err) {
        await client.query("rollback");
        throw err;
      }
    }
    return ran;
  } finally {
    await client.query("select pg_advisory_unlock(727274)").catch(() => undefined);
    client.release();
  }
}
