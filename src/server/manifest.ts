import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";

/**
 * `.local/storage/MANIFEST.json` records which versions produced the data on
 * disk so a future you (or a migration script) can tell what it is looking at.
 * See docs/data-and-migrations.md.
 */
export type Manifest = {
  app_version: string;
  schema_version: string | null;
  postgres_major: number;
  postgres_version: string;
  postgres_image: string | null;
  pgvector_version: string | null;
  embed_dims: number;
  created_at: string;
  last_started_at: string;
};

export type ManifestInput = {
  storageDir: string;
  appVersion: string;
  postgresImage?: string | null;
  embedDims: number;
};

export class ManifestMismatchError extends Error {}

export async function syncManifest(pool: Pool, input: ManifestInput): Promise<Manifest> {
  const ver = await pool.query<{ num: string; text: string }>(
    "select current_setting('server_version_num') as num, current_setting('server_version') as text",
  );
  const major = Math.floor(Number(ver.rows[0].num) / 10000);

  const vec = await pool.query<{ extversion: string }>(
    "select extversion from pg_extension where extname = 'vector'",
  );

  const schema = await pool
    .query<{ version: string }>("select version from schema_migrations order by version desc limit 1")
    .then((r) => r.rows[0]?.version ?? null)
    .catch(() => null);

  const file = path.join(input.storageDir, "MANIFEST.json");
  let previous: Manifest | undefined;
  try {
    previous = JSON.parse(await readFile(file, "utf8")) as Manifest;
  } catch {
    previous = undefined;
  }

  if (previous && previous.postgres_major !== major) {
    throw new ManifestMismatchError(
      `Data was created with Postgres ${previous.postgres_major} but the server is ${major}. ` +
        "Do not point a different major version at this data. Dump and restore into a new " +
        "postgres/<N> directory (see docs/data-and-migrations.md).",
    );
  }
  if (previous && previous.embed_dims !== input.embedDims) {
    throw new ManifestMismatchError(
      `EMBED_DIMS is ${input.embedDims} but stored vectors use ${previous.embed_dims}. ` +
        "Changing the embedding size requires a re-embed migration.",
    );
  }

  const now = new Date().toISOString();
  const manifest: Manifest = {
    app_version: input.appVersion,
    schema_version: schema,
    postgres_major: major,
    postgres_version: ver.rows[0].text,
    postgres_image: input.postgresImage ?? previous?.postgres_image ?? null,
    pgvector_version: vec.rows[0]?.extversion ?? null,
    embed_dims: input.embedDims,
    created_at: previous?.created_at ?? now,
    last_started_at: now,
  };

  await mkdir(input.storageDir, { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(manifest, null, 2) + "\n");
  await rename(tmp, file);
  return manifest;
}
