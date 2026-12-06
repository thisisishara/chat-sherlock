/** Applies drizzle/*.sql and syncs .local/storage/MANIFEST.json. See docs/data-and-migrations.md. */
import path from "node:path";
import { createPool } from "../src/server/db/pool";
import { runMigrations } from "../src/server/db/migrate";
import { syncManifest } from "../src/server/manifest";
import pkg from "../package.json" with { type: "json" };

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set");

const pool = createPool(url);
try {
  const ran = await runMigrations(pool, path.resolve(process.cwd(), "drizzle"), console.log);
  console.log(ran ? `applied ${ran} migration(s)` : "database is up to date");
  const manifest = await syncManifest(pool, {
    storageDir: process.env.LOCAL_STORAGE_DIR ?? "./.local/storage",
    appVersion: pkg.version,
    postgresImage: process.env.PG_IMAGE,
    embedDims: Number(process.env.EMBED_DIMS ?? 1536),
  });
  console.log(`manifest: postgres ${manifest.postgres_version}, pgvector ${manifest.pgvector_version}, schema ${manifest.schema_version}`);
} finally {
  await pool.end();
}
