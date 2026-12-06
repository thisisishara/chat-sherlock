import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { runAnalysis } from "@/server/analysis/pipeline";
import { getAnalysisStatus } from "@/server/data/analysis";
import { createImport } from "@/server/data/imports";
import { mergeConversation, previewMerge } from "@/server/data/merge";
import { getPool } from "@/server/db";
import { ADAPTERS } from "@/server/importer/adapters";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { writeBackupZip, type FixtureBackup } from "../support/backup-fixture";
import { fakeDeps } from "../support/fake-ai";
import { makeUser, resetDb } from "../support/tenancy";

const q = (sql: string, p: unknown[] = []) => getPool().query(sql, p);
const T0 = Date.UTC(2026, 3, 28, 21, 0, 0);
let dir: string;

// The "real" chat: a Snapchat backup with alex, under Snapchat usernames.
const snap: FixtureBackup = {
  friends: { alex: "Alex" },
  conversations: {
    alex: [
      { from: "me_snap", me: true, ms: T0, content: "hi on snapchat" },
      { from: "alex", ms: T0 + 1000, content: "hey from snap" },
    ],
  },
};

// Its beginning on another app, under different names, one hour earlier.
const early = (extra: object[] = []) => ({
  me: "peppermint",
  conversations: [
    {
      key: "chitchat:dots",
      displayName: "@dots (Chitchat)",
      messages: [
        { at: new Date(T0 - 3_600_000).toISOString(), from: "dots", text: "hey stranger" },
        { at: new Date(T0 - 3_599_000).toISOString(), from: "peppermint", text: "hello there" },
        { at: new Date(T0 - 3_598_000).toISOString(), from: "dots", kind: "media" },
        ...extra,
      ],
    },
  ],
});

async function importSnap(userId: string) {
  const file = path.join(dir, "snap.zip");
  await writeBackupZip(file, snap);
  const imp = await createImport(userId, { filename: "snap.zip", source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  await scanBackup(userId, imp.id, file);
  await commitBackup(userId, imp.id, file, ["alex"]);
  return (await q("select id from conversations where user_id = $1 and key = 'alex'", [userId])).rows[0].id as string;
}

async function importGeneric(userId: string, data: unknown, name = "early") {
  const file = path.join(dir, `${name}.json`);
  await writeFile(file, JSON.stringify(data));
  const imp = await createImport(userId, { filename: `${name}.json`, source: "upload", platform: "generic", filePath: file, sizeBytes: 1, status: "uploaded" });
  const scan = await ADAPTERS.generic.scan(userId, imp.id, file);
  const stats = await ADAPTERS.generic.commit(userId, imp.id, file, ["generic:chitchat:dots"]);
  const id = (await q("select id from conversations where user_id = $1 and key = 'generic:chitchat:dots'", [userId])).rows[0]?.id as string | undefined;
  return { scan, stats, id, importId: imp.id };
}

const senders = async (conversationId: string) =>
  (await q("select sender_username, sender_is_me, body from messages where conversation_id = $1 order by sent_at_ms, id", [conversationId])).rows;

beforeEach(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-merge-"));
});

describe("mergeConversation", () => {
  it("previews the name mapping", async () => {
    const u = await makeUser("p", { approved: true });
    const target = await importSnap(u.id);
    const { id: source } = await importGeneric(u.id, early());
    const p = await previewMerge(u.id, source!, target);
    expect(p?.source).toMatchObject({ me: "peppermint", other: "dots", messageCount: 3 });
    expect(p?.target).toMatchObject({ me: "me_snap", other: "alex", messageCount: 2 });
    expect(await previewMerge(u.id, target, target)).toBeNull();
  });

  it("moves messages under the target's names, keeps ids, removes the source and fixes counts", async () => {
    const u = await makeUser("m", { approved: true });
    const target = await importSnap(u.id);
    const { id: source, importId } = await importGeneric(u.id, early());
    const ids = (await q("select id from messages where conversation_id = $1 order by id", [source])).rows.map((r) => r.id);

    const r = await mergeConversation(u.id, source!, target);
    expect(r).toEqual({ ok: true, moved: 3, duplicates: 0, backlog: 0 });

    expect(await senders(target)).toEqual([
      { sender_username: "alex", sender_is_me: false, body: "hey stranger" },
      { sender_username: "me_snap", sender_is_me: true, body: "hello there" },
      { sender_username: "alex", sender_is_me: false, body: null },
      { sender_username: "me_snap", sender_is_me: true, body: "hi on snapchat" },
      { sender_username: "alex", sender_is_me: false, body: "hey from snap" },
    ]);
    expect((await q("select id from messages where id = any($1::bigint[]) and conversation_id = $2", [ids, target])).rows).toHaveLength(3);
    expect((await q("select 1 from conversations where id = $1", [source])).rows).toHaveLength(0);
    const c = (await q("select display_name, message_count, first_message_at from conversations where id = $1", [target])).rows[0];
    expect(c).toMatchObject({ display_name: "Alex", message_count: 5 });
    expect(new Date(c.first_message_at).getTime()).toBe(T0 - 3_600_000);
    expect((await q("select conversation_id, new_messages from conversation_imports where import_id = $1", [importId])).rows).toEqual([{ conversation_id: target, new_messages: 3 }]);
    expect((await q("select key, conversation_id from conversation_aliases where user_id = $1", [u.id])).rows).toEqual([{ key: "generic:chitchat:dots", conversation_id: target }]);
  });

  it("re-importing the merged chat's export adds only new messages, to the target, under its names", async () => {
    const u = await makeUser("r", { approved: true });
    const target = await importSnap(u.id);
    const { id: source } = await importGeneric(u.id, early());
    await mergeConversation(u.id, source!, target);

    const again = await importGeneric(u.id, early([{ at: new Date(T0 - 3_000_000).toISOString(), from: "peppermint", text: "one more" }]), "again");
    expect(again.id).toBeUndefined(); // no chat re-created
    expect(again.scan.conversations[0]).toMatchObject({ messages: 4, newMessages: 1, existingMessages: 3 });
    expect(again.stats.conversations[0]).toMatchObject({ newMessages: 1, existingMessages: 3 });
    const rows = await senders(target);
    expect(rows).toHaveLength(6);
    expect(rows.find((x) => x.body === "one more")).toEqual({ sender_username: "me_snap", sender_is_me: true, body: "one more" });
    expect((await q("select display_name, message_count from conversations where id = $1", [target])).rows[0]).toEqual({ display_name: "Alex", message_count: 6 });
  });

  it("queues moved messages below an analysed chat's watermark and the next run windows them", async () => {
    const u = await makeUser("a", { approved: true });
    const { id: source } = await importGeneric(u.id, early()); // imported first: lower ids
    const target = await importSnap(u.id);
    await runAnalysis(u.id, target, "index", fakeDeps());
    expect((await getAnalysisStatus(u.id, target)).pendingMessages).toBe(0);

    const r = await mergeConversation(u.id, source!, target);
    expect(r).toMatchObject({ ok: true, moved: 3, backlog: 3 });
    expect((await getAnalysisStatus(u.id, target)).pendingMessages).toBe(2); // the media message has no text

    await runAnalysis(u.id, target, "index", fakeDeps());
    expect((await getAnalysisStatus(u.id, target)).pendingMessages).toBe(0);
    expect((await q("select backlog_message_ids from analysis_state where conversation_id = $1", [target])).rows[0].backlog_message_ids).toEqual([]);
    const windowed = (await q("select array_agg(x) ids from windows, unnest(message_ids) x where conversation_id = $1", [target])).rows[0].ids.map(Number);
    const moved = (await q("select id from messages where conversation_id = $1 and body = any($2)", [target, ["hey stranger", "hello there"]])).rows.map((x) => Number(x.id));
    expect(windowed).toEqual(expect.arrayContaining(moved));
  });

  it("re-points Ask threads and saved sources", async () => {
    const u = await makeUser("k", { approved: true });
    const target = await importSnap(u.id);
    const { id: source } = await importGeneric(u.id, early());
    const t = (await q("insert into ask_threads (user_id, title, scope) values ($1, 't', $2) returning id", [u.id, { kind: "chat", conversationId: source }])).rows[0].id;
    await q("insert into ask_messages (thread_id, user_id, role, content, sources) values ($1, $2, 'assistant', 'a', $3)", [
      t,
      u.id,
      JSON.stringify([{ n: 1, conversationId: source, messageId: 1 }, { n: 2, conversationId: target, messageId: 2 }]),
    ]);
    await mergeConversation(u.id, source!, target);
    expect((await q("select scope from ask_threads where id = $1", [t])).rows[0].scope).toEqual({ kind: "chat", conversationId: target });
    const src = (await q("select sources from ask_messages where thread_id = $1", [t])).rows[0].sources;
    expect(src.map((s: { conversationId: string }) => s.conversationId)).toEqual([target, target]);
  });

  it("refuses another user's chat, the same chat and a chat being analysed", async () => {
    const u = await makeUser("x", { approved: true });
    const other = await makeUser("y", { approved: true });
    const target = await importSnap(u.id);
    const { id: source } = await importGeneric(u.id, early());
    const theirs = await importSnap(other.id);

    expect(await mergeConversation(u.id, source!, theirs)).toEqual({ ok: false, error: "Chat not found" });
    expect(await mergeConversation(other.id, source!, theirs)).toEqual({ ok: false, error: "Chat not found" });
    expect((await mergeConversation(u.id, target, target)).ok).toBe(false);
    await q("insert into analysis_state (conversation_id, user_id, status) values ($1, $2, 'running')", [target, u.id]);
    expect(await mergeConversation(u.id, source!, target)).toMatchObject({ ok: false, error: expect.stringContaining("analysis is running") });
    expect((await q("select count(*)::int n from messages where conversation_id = $1", [source])).rows[0].n).toBe(3);
    expect((await q("select count(*)::int n from messages where user_id = $1", [other.id])).rows[0].n).toBe(2);
  });
});
