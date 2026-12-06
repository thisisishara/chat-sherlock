import { existsSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (session.userId ? { user: { id: session.userId } } : null) }));

import { POST } from "@/app/api/imports/route";
import { getImport } from "@/server/data/imports";
import { getPool } from "@/server/db";
import { makeUser, resetDb } from "../support/tenancy";

const post = (name: string, body: BodyInit | null) =>
  POST(new Request(`http://localhost/api/imports?filename=${encodeURIComponent(name)}`, { method: "POST", body, ...(body ? { duplex: "half" } : {}) } as RequestInit));

beforeEach(async () => {
  await resetDb();
  session.userId = null;
});

describe("POST /api/imports", () => {
  it("rejects anonymous and unapproved users", async () => {
    expect((await post("a.zip", "x")).status).toBe(401);
    const pending = await makeUser("pending");
    session.userId = pending.id;
    expect((await post("a.zip", "x")).status).toBe(401);
  });

  it("rejects non-zip files and empty bodies", async () => {
    session.userId = (await makeUser("ok", { approved: true })).id;
    expect((await post("notes.txt", "x")).status).toBe(400);
    expect((await post("a.zip", null)).status).toBe(400);
  });

  it("stores the upload in staging, creates the import and queues a scan", async () => {
    const user = await makeUser("ok2", { approved: true });
    session.userId = user.id;
    const res = await post("../../evil/backup.zip", "zip-bytes");
    expect(res.status).toBe(200);
    const { id } = (await res.json()) as { id: string };
    const imp = await getImport(user.id, id);
    expect(imp).toMatchObject({ filename: "backup.zip", source: "upload", status: "scanning", sizeBytes: 9 });
    expect(existsSync(imp!.filePath!)).toBe(true);
    const jobs = await getPool().query("select kind from jobs where user_id = $1", [user.id]);
    expect(jobs.rows.map((r) => r.kind)).toEqual(["import.scan"]);
  });
});
