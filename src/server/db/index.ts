import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";
import { getEnv } from "../env";
import { createPool } from "./pool";

const globalForDb = globalThis as unknown as { __pgPool?: Pool };

export function getPool(): Pool {
  globalForDb.__pgPool ??= createPool(getEnv().DATABASE_URL);
  return globalForDb.__pgPool;
}

export function getDb() {
  return drizzle(getPool());
}
