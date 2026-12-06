import path from "node:path";
import { loadEnv } from "vite";
import { Pool } from "pg";
import { runMigrations } from "../../src/server/db/migrate";
import { databaseName, testDatabaseUrl, withDatabase } from "./db-url";

/** Recreate the test database from scratch and apply every migration. */
export default async function setup() {
  const base = loadEnv("test", process.cwd(), "").DATABASE_URL;
  const testUrl = testDatabaseUrl(base);
  const name = databaseName(testUrl);

  const admin = new Pool({ connectionString: withDatabase(testUrl, "postgres") });
  try {
    await admin.query(`drop database if exists "${name}" with (force)`);
    await admin.query(`create database "${name}"`);
  } finally {
    await admin.end();
  }

  const pool = new Pool({ connectionString: testUrl });
  try {
    await runMigrations(pool, path.resolve(process.cwd(), "drizzle"));
  } finally {
    await pool.end();
  }
}
