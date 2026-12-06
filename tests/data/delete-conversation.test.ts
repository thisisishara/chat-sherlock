import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db";
import { createImport } from "@/server/data/imports";
import { deleteConversation } from "@/server/data/conversations";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { mediaAbsPath } from "@/server/importer/storage";
import { makeUser, resetDb } from "../support/tenancy";
import { writeBackupZip, type FixtureBackup } from "../support/backup-fixture";

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const q = (sql: string, p: unknown[] = []) => getPool().query(sql, p);
let dir: string;

const backup: FixtureBackup = {
  friends: { alex: "Alex R.", bo: "Bo" },
  conversations: {
    alex: [
      { from: "me_user", me: true, ms: T0, content: "hello" },
      { from: "alex", ms: T0 + 2000, type: "MEDIA", saved: true, mediaIds: ["b~PHOTO1"] },
    ],
    bo: [{ from: "bo", ms: T0, content: "yo" }],
  },
  media: { "b~PHOTO1": Buffer.from("photo-bytes-1") },
};

async function importAll(userId: string) {
  const file = path.join(dir, "b.zip");
  await writeBackupZip(file, backup);
  const imp = await createImport(userId, { filename: "b.zip", source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  await scanBackup(userId, imp.id, file);
  await commitBackup(userId, imp.id, file, ["alex", "bo"]);
}
const convoId = async (userId: string, key: string) => (await q("select id from conversations where user_id = $1 and key = $2", [userId, key])).rows[0].id as string;

beforeEach(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-fixture-"));
});
afterAll(async () => {
  await rm(path.join(os.tmpdir(), "chat-sherlock-test-storage"), { recursive: true, force: true });
});

describe("deleteConversation", () => {
  it("removes the chat, its messages and its now-unused media file, and leaves other chats alone", async () => {
    const me = await makeUser("me");
    await importAll(me.id);
    const alex = await convoId(me.id, "alex");
    const bo = await convoId(me.id, "bo");
    const file = (await q("select storage_path from media where user_id = $1", [me.id])).rows[0].storage_path as string;
    expect(existsSync(mediaAbsPath(file))).toBe(true);

    const r = await deleteConversation(me.id, alex);
    expect(r).toMatchObject({ ok: true, mediaFiles: 1 });
    expect((await q("select 1 from conversations where id = $1", [alex])).rows).toHaveLength(0);
    expect((await q("select 1 from messages where conversation_id = $1", [alex])).rows).toHaveLength(0);
    expect((await q("select 1 from media where user_id = $1", [me.id])).rows).toHaveLength(0);
    expect(existsSync(mediaAbsPath(file))).toBe(false);
    expect((await q("select 1 from messages where conversation_id = $1", [bo])).rows).toHaveLength(1);
  });

  it("refuses another user's chat and a chat that is being analysed", async () => {
    const me = await makeUser("me");
    const other = await makeUser("other");
    await importAll(me.id);
    const alex = await convoId(me.id, "alex");

    expect(await deleteConversation(other.id, alex)).toMatchObject({ ok: false });
    expect((await q("select 1 from conversations where id = $1", [alex])).rows).toHaveLength(1);

    await q("insert into analysis_state (conversation_id, user_id, status) values ($1, $2, 'running')", [alex, me.id]);
    expect(await deleteConversation(me.id, alex)).toMatchObject({ ok: false });
    expect((await q("select 1 from conversations where id = $1", [alex])).rows).toHaveLength(1);
  });
});
