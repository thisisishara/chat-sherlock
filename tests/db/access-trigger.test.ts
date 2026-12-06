import { beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db";
import { resetDb } from "../support/tenancy";

const q = (sql: string, params: unknown[] = []) => getPool().query(sql, params);
const insert = (id: string, login: string, extra = "") =>
  q(`insert into users (github_id, github_login ${extra ? ", " + extra.split("=")[0] : ""}) values ($1, $2 ${extra ? ", " + extra.split("=")[1] : ""}) returning *`, [id, login]);

beforeEach(resetDb);

describe("users access trigger", () => {
  it("makes thisisishara admin + approved + shared keys, whatever the insert says", async () => {
    const { rows } = await q(
      "insert into users (github_id, github_login, role, approval_status, use_shared_keys) values ('1','thisisishara','user','denied',false) returning *",
    );
    expect(rows[0]).toMatchObject({ role: "admin", approval_status: "approved", use_shared_keys: true });
  });

  it("matches the admin login case-insensitively", async () => {
    const { rows } = await insert("1", "ThisIsIshara");
    expect(rows[0].role).toBe("admin");
  });

  it("cannot demote or deny the admin by update", async () => {
    await insert("1", "thisisishara");
    const { rows } = await q("update users set role='user', approval_status='denied', use_shared_keys=false where github_id='1' returning *");
    expect(rows[0]).toMatchObject({ role: "admin", approval_status: "approved", use_shared_keys: true });
  });

  it("new users start pending, non-admin, without shared keys", async () => {
    const { rows } = await insert("2", "someone");
    expect(rows[0]).toMatchObject({ role: "user", approval_status: "pending", use_shared_keys: false });
  });

  it("rejects making anyone else admin (insert and update)", async () => {
    await expect(q("insert into users (github_id, github_login, role) values ('3','mallory','admin')")).rejects.toThrow(/thisisishara/);
    await insert("4", "bob");
    await expect(q("update users set role='admin' where github_id='4'")).rejects.toThrow(/thisisishara/);
  });

  it("enforces unique github ids and case-insensitive unique logins", async () => {
    await insert("5", "carol");
    await expect(insert("5", "other")).rejects.toThrow();
    await expect(insert("6", "CAROL")).rejects.toThrow();
  });
});
