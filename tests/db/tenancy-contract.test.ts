import { describe, expect, it } from "vitest";
import { getPool } from "@/server/db";

// Tables that are not user-owned. Anything else MUST carry a non-null user_id referencing users(id),
// so isolation (and a later switch to Postgres RLS) never depends on remembering a column.
const NOT_USER_OWNED = new Set(["users", "app_meta", "schema_migrations"]);

describe("tenancy contract", () => {
  it("every user-owned table has user_id uuid NOT NULL → users(id)", async () => {
    const tables = await getPool().query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE'",
    );
    const offenders: string[] = [];
    for (const { table_name } of tables.rows) {
      if (NOT_USER_OWNED.has(table_name)) continue;
      const col = await getPool().query(
        `select 1 from information_schema.columns
         where table_schema='public' and table_name=$1 and column_name='user_id' and data_type='uuid' and is_nullable='NO'`,
        [table_name],
      );
      const fk = await getPool().query(
        `select 1 from pg_constraint c
         join pg_class t on t.oid = c.conrelid
         join pg_class r on r.oid = c.confrelid
         where c.contype='f' and t.relname=$1 and r.relname='users'`,
        [table_name],
      );
      if (!col.rowCount || !fk.rowCount) offenders.push(table_name);
    }
    expect(offenders).toEqual([]);
  });
});
