import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db";
import { createImport } from "@/server/data/imports";
import { ADAPTERS } from "@/server/importer/adapters";
import { makeUser, resetDb, twoUsers } from "../support/tenancy";

const q = (sql: string, p: unknown[] = []) => getPool().query(sql, p);
let dir: string;

const file1 = {
  format: "chat-sherlock/v1",
  me: "me",
  conversations: [
    {
      key: "alex",
      displayName: "Alex",
      messages: [
        { at: "2024-01-01T10:00:00Z", from: "me", text: "hello" },
        { at: "2024-01-01T10:01:00Z", from: "alex", text: "hey" },
        { at: "2024-01-01T10:02:00Z", from: "alex", kind: "media" },
      ],
    },
    { key: "crew", messages: [{ at: "2024-01-01T10:00:00Z", from: "a", text: "1" }, { at: "2024-01-01T10:00:01Z", from: "b", text: "2" }] },
  ],
};

async function run(userId: string, name: string, data: unknown, select?: string[]) {
  const file = path.join(dir, `${name}.json`);
  await writeFile(file, JSON.stringify(data));
  const imp = await createImport(userId, { filename: `${name}.json`, source: "upload", platform: "generic", filePath: file, sizeBytes: 1, status: "uploaded" });
  const scan = await ADAPTERS.generic.scan(userId, imp.id, file);
  const stats = await ADAPTERS.generic.commit(userId, imp.id, file, select ?? scan.conversations.map((c) => c.key));
  return { imp, scan, stats };
}

beforeEach(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-generic-"));
});

describe("generic import", () => {
  it("scans, imports 1:1 chats, skips groups", async () => {
    const u = await makeUser("gen", { approved: true });
    const { imp, scan, stats } = await run(u.id, "one", file1);
    expect(imp.platform).toBe("generic");
    expect(scan).toMatchObject({ meUsername: "me", chatMediaFiles: 0 });
    expect(scan.conversations.find((c) => c.key === "generic:alex")).toMatchObject({ messages: 3, newMessages: 3, mediaMessages: 1, isGroup: false });
    expect(scan.conversations.find((c) => c.key === "generic:crew")?.isGroup).toBe(true);
    expect(stats.conversations).toEqual([{ key: "generic:alex", newMessages: 3, existingMessages: 0, newMedia: 0 }]);

    const convs = await q("select key, display_name, counterpart_username, message_count from conversations where user_id = $1", [u.id]);
    expect(convs.rows).toEqual([{ key: "generic:alex", display_name: "Alex", counterpart_username: "alex", message_count: 3 }]);
    const msgs = await q("select sender_is_me, kind, body from messages where user_id = $1 order by sent_at_ms", [u.id]);
    expect(msgs.rows).toEqual([
      { sender_is_me: true, kind: "text", body: "hello" },
      { sender_is_me: false, kind: "text", body: "hey" },
      { sender_is_me: false, kind: "media", body: null },
    ]);
    const hist = await q("select new_messages from conversation_imports where import_id = $1", [imp.id]);
    expect(hist.rows).toEqual([{ new_messages: 3 }]);
  });

  it("re-importing adds only new messages", async () => {
    const u = await makeUser("gen2", { approved: true });
    await run(u.id, "one", file1);
    const again = await run(u.id, "again", file1);
    expect(again.scan.conversations.find((c) => c.key === "generic:alex")).toMatchObject({ newMessages: 0, existingMessages: 3 });
    expect(again.stats.conversations[0]).toMatchObject({ newMessages: 0, existingMessages: 3 });

    const longer = structuredClone(file1);
    longer.conversations[0].messages.push({ at: "2024-01-02T09:00:00Z", from: "me", text: "next day" });
    const r = await run(u.id, "longer", longer);
    expect(r.stats.conversations[0]).toMatchObject({ newMessages: 1, existingMessages: 3 });
    expect((await q("select message_count from conversations where user_id = $1", [u.id])).rows[0].message_count).toBe(4);
  });

  it("keeps users apart", async () => {
    const { a, b } = await twoUsers();
    await run(a.id, "a", file1);
    const r = await run(b.id, "b", file1);
    expect(r.scan.conversations.find((c) => c.key === "generic:alex")?.newMessages).toBe(3);
    const counts = await q("select user_id, count(*)::int as n from messages group by 1 order by 1");
    expect(counts.rows.map((x) => x.n)).toEqual([3, 3]);
  });
});
