import { once } from "node:events";
import { createWriteStream, existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ZipFile } from "yazl";
import { getPool } from "@/server/db";
import { createImport } from "@/server/data/imports";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { mediaAbsPath } from "@/server/importer/storage";
import { makeUser, resetDb } from "../support/tenancy";
import { writeBackupZip, type FixtureBackup } from "../support/backup-fixture";

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);
const q = (sql: string, p: unknown[] = []) => getPool().query(sql, p);
let dir: string;

const backup1: FixtureBackup = {
  friends: { alex: "Alex R." },
  conversations: {
    alex: [
      { from: "me_user", me: true, ms: T0, content: "hello" },
      { from: "alex", ms: T0 + 1000, content: "hey!" },
      { from: "alex", ms: T0 + 2000, type: "MEDIA", saved: true, mediaIds: ["b~PHOTO1"] },
      { from: "alex", ms: T0 + 3000, type: "NOTE" }, // voice note, no id in this backup
      { from: "alex", ms: T0 + 4000, type: "STICKER" },
    ],
    gang: [
      { from: "me_user", me: true, ms: T0, content: "hi all", title: "The gang" },
      { from: "bo", ms: T0 + 1, content: "yo", title: "The gang" },
    ],
  },
  media: { "b~PHOTO1": Buffer.from("photo-bytes-1"), "b~UNUSED": Buffer.from("not referenced by any message") },
};

// Later backup: overlaps, adds messages, and now links the voice note to a file.
const backup2: FixtureBackup = {
  conversations: {
    alex: [
      ...backup1.conversations.alex.slice(0, 3),
      { from: "alex", ms: T0 + 3000, type: "NOTE", saved: true, mediaIds: ["b~NOTE1"] },
      { from: "alex", ms: T0 + 4000, type: "STICKER" },
      { from: "me_user", me: true, ms: T0 + 5000, content: "new message" },
      { from: "alex", ms: T0 + 6000, content: "and another" },
    ],
  },
  media: { "b~PHOTO1": Buffer.from("photo-bytes-1"), "b~NOTE1": Buffer.from("voice-bytes") },
};

async function run(userId: string, name: string, b: FixtureBackup, select: string[]) {
  const file = path.join(dir, `${name}.zip`);
  await writeBackupZip(file, b);
  const imp = await createImport(userId, { filename: `${name}.zip`, source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  const scan = await scanBackup(userId, imp.id, file);
  const stats = await commitBackup(userId, imp.id, file, select);
  return { imp, scan, stats, file };
}

beforeEach(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-fixture-"));
});
afterAll(async () => {
  await rm(path.join(os.tmpdir(), "chat-sherlock-test-storage"), { recursive: true, force: true });
});

describe("scan", () => {
  it("detects conversations, flags groups, and reports what is new", async () => {
    const u = await makeUser("scanner", { approved: true });
    const file = path.join(dir, "b1.zip");
    await writeBackupZip(file, backup1);
    const imp = await createImport(u.id, { filename: "b1.zip", source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
    const scan = await scanBackup(u.id, imp.id, file);

    expect(scan.meUsername).toBe("me_user");
    expect(scan.chatMediaFiles).toBe(2);
    const alex = scan.conversations.find((c) => c.key === "alex")!;
    expect(alex).toMatchObject({ displayName: "Alex R.", messages: 5, newMessages: 5, existingMessages: 0, mediaMessages: 3, linkedFiles: 1, isGroup: false });
    expect(alex.firstAt).toBe(new Date(T0).toISOString());
    expect(scan.conversations.find((c) => c.key === "gang")!.isGroup).toBe(true);
  });

  it("rejects something that is not a Snapchat export", async () => {
    const u = await makeUser("scanner2", { approved: true });
    const file = path.join(dir, "bad.zip");
    const z = new ZipFile();
    const out = createWriteStream(file);
    z.outputStream.pipe(out);
    z.addBuffer(Buffer.from("hello"), "readme.txt");
    z.end();
    await once(out, "close");
    await expect(scanBackup(u.id, "00000000-0000-0000-0000-000000000000", file)).rejects.toThrow(/chat_history\.json was not found/);
  });
});

describe("commit", () => {
  it("imports selected 1:1 conversations, skips groups, stores media content-addressed", async () => {
    const u = await makeUser("importer", { approved: true });
    const { stats } = await run(u.id, "b1", backup1, ["alex", "gang"]);

    expect(stats.conversations).toEqual([{ key: "alex", newMessages: 5, existingMessages: 0, newMedia: 1 }]);
    const convs = await q("select key, display_name, message_count, first_message_at, last_message_at from conversations where user_id = $1", [u.id]);
    expect(convs.rows).toHaveLength(1);
    expect(convs.rows[0]).toMatchObject({ key: "alex", display_name: "Alex R.", message_count: 5 });

    const msgs = await q("select kind, body, is_saved from messages where user_id = $1 order by sent_at_ms", [u.id]);
    expect(msgs.rows.map((r) => r.kind)).toEqual(["text", "text", "media", "voice", "sticker"]);

    const links = await q("select mm.snap_media_id, m.storage_path, m.bytes from message_media mm left join media m on m.id = mm.media_id where mm.user_id = $1", [u.id]);
    expect(links.rows).toHaveLength(1);
    expect(existsSync(mediaAbsPath(links.rows[0].storage_path))).toBe(true);
    expect(links.rows[0].storage_path).toContain(u.id);
    // the file nobody references is not copied
    expect((await q("select count(*)::int as n from media where user_id = $1", [u.id])).rows[0].n).toBe(1);
  });

  it("is idempotent: importing the same backup again adds nothing", async () => {
    const u = await makeUser("again", { approved: true });
    await run(u.id, "b1", backup1, ["alex"]);
    const second = await run(u.id, "b1b", backup1, ["alex"]);
    expect(second.scan.conversations.find((c) => c.key === "alex")).toMatchObject({ newMessages: 0, existingMessages: 5 });
    expect(second.stats.conversations[0]).toMatchObject({ newMessages: 0, existingMessages: 5, newMedia: 0 });
    expect((await q("select count(*)::int as n from messages where user_id = $1", [u.id])).rows[0].n).toBe(5);
    expect((await q("select count(*)::int as n from media where user_id = $1", [u.id])).rows[0].n).toBe(1);
  });

  it("a later overlapping backup extends the conversation and back-fills media", async () => {
    const u = await makeUser("extender", { approved: true });
    await run(u.id, "b1", backup1, ["alex"]);
    const second = await run(u.id, "b2", backup2, ["alex"]);

    expect(second.scan.conversations[0]).toMatchObject({ messages: 7, newMessages: 2, existingMessages: 5 });
    expect(second.stats.conversations[0]).toMatchObject({ newMessages: 2, existingMessages: 5, newMedia: 1 });
    expect((await q("select message_count from conversations where user_id = $1", [u.id])).rows[0].message_count).toBe(7);

    // the voice note that had no file now has one, and is flagged saved
    const note = await q(
      `select m.is_saved, mm.snap_media_id, med.id as media_id from messages m
       join message_media mm on mm.message_id = m.id left join media med on med.id = mm.media_id
       where m.user_id = $1 and m.kind = 'voice'`,
      [u.id],
    );
    expect(note.rows).toHaveLength(1);
    expect(note.rows[0]).toMatchObject({ is_saved: true, snap_media_id: "b~NOTE1" });
    expect(note.rows[0].media_id).not.toBeNull();
    // PHOTO1 appears in both backups but is stored once
    expect((await q("select count(*)::int as n from media where user_id = $1", [u.id])).rows[0].n).toBe(2);
  });

  it("back-fills messages of conversations that are not selected in the later import", async () => {
    const u = await makeUser("backfill", { approved: true });
    const first = { ...backup1, media: { "b~UNUSED": Buffer.from("x") } }; // photo file missing in backup 1
    await run(u.id, "b1", first, ["alex"]);
    expect((await q("select count(*)::int as n from message_media where user_id = $1 and media_id is null", [u.id])).rows[0].n).toBe(1);

    const later: FixtureBackup = { conversations: { other: [{ from: "x", ms: T0, content: "unrelated" }] }, media: { "b~PHOTO1": Buffer.from("photo-bytes-1") } };
    const r = await run(u.id, "b3", later, ["other"]);
    expect(r.stats.backfilledMedia).toBe(1);
    expect((await q("select count(*)::int as n from message_media where user_id = $1 and media_id is null", [u.id])).rows[0].n).toBe(0);
  });

  it("keeps two users' data and media completely separate", async () => {
    const a = await makeUser("usera", { approved: true });
    const b = await makeUser("userb", { approved: true });
    await run(a.id, "a1", backup1, ["alex"]);
    await run(b.id, "b1", backup1, ["alex"]);

    for (const [uid, other] of [[a.id, b.id], [b.id, a.id]] as const) {
      expect((await q("select count(*)::int as n from messages where user_id = $1", [uid])).rows[0].n).toBe(5);
      const leak = await q(
        `select count(*)::int as n from messages m join conversations c on c.id = m.conversation_id where m.user_id = $1 and c.user_id <> $1`,
        [uid],
      );
      expect(leak.rows[0].n).toBe(0);
      const paths = (await q("select storage_path from media where user_id = $1", [uid])).rows.map((r) => r.storage_path as string);
      expect(paths.every((p) => p.includes(uid) && !p.includes(other))).toBe(true);
    }
    expect((await q("select count(*)::int as n from conversations")).rows[0].n).toBe(2);
  });

  it("handles files ordered oldest-first the same as newest-first", async () => {
    const u = await makeUser("order", { approved: true });
    await run(u.id, "n1", { ...backup1, newestFirst: false }, ["alex"]);
    const r = await run(u.id, "n2", backup1, ["alex"]);
    expect(r.stats.conversations[0]).toMatchObject({ newMessages: 0, existingMessages: 5 });
  });
});
