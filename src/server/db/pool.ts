import { Pool } from "pg";

/** Framework-free pool factory, shared by the app and scripts/migrate.ts. */
export function createPool(connectionString: string): Pool {
  return new Pool({ connectionString, max: 10 });
}
