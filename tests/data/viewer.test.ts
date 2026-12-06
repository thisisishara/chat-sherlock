import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ userId: null as string | null }));
vi.mock("@/auth", () => ({ auth: async () => (session.userId ? { user: { id: session.userId } } : null) }));

import { GET } from "@/app/api/media/[id]/route";
import { listConversations } from "@/server/data/conversations";
import { createImport } from "@/server/data/imports";
import { getConversation, listMessages } from "@/server/data/messages";
import { keywordSearch } from "@/server/search/keyword";
import { getPool } from "@/server/db";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { writeBackupZip, type FixtureBackup } from "../support/backup-fixture";
import { makeUser, resetDb } from "../support/tenancy";

const T0 = Date.UTC(2026, 0, 1);
const PHOTO = Buffer.from("0123456789");

const backup: FixtureBackup = {
  friends: { alex: "Alex" },
  conversations: {
    alex: [
      ...Array.from({ length: 12 }, (_, i) => ({ from: i % 2 ? "alex" : "me_user", me: i % 2 === 0, ms: T0 + i * 1000, content: i === 5 ? "the secret pineapple plan" : `message ${i}` })),
      { from: "alex", ms: T0 + 20_000, type: "MEDIA", saved: true, mediaIds: ["b~P1"] },
      { from: "alex", ms: T0 + 21_000, type: "NOTE" },
    ],
  },
  media: { "b~P1": PHOTO },
};

let dir: string;
async function load(userId: string) {
  const file = path.join(dir, `${userId}.zip`);
  await writeBackupZip(file, backup);
  const imp = await createImport(userId, { filename: "b.zip", source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  await scanBackup(userId, imp.id, file);
  await commitBackup(userId, imp.id, file, ["alex"]);
  return (await listConversations(userId))[0];
}

let a: { userId: string; convo: string };
let b: { userId: string; convo: string };

beforeAll(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-viewer-"));
  const ua = await makeUser("viewer-a", { approved: true });
  const ub = await makeUser("viewer-b", { approved: true });
  a = { userId: ua.id, convo: (await load(ua.id)).id };
  b = { userId: ub.id, convo: (await load(ub.id)).id };
});

describe("listConversations", () => {
  it("counts media and missing media", async () => {
    const [c] = await listConversations(a.userId);
    expect(c).toMatchObject({ messageCount: 14, mediaTotal: 1, mediaMissing: 0 });
  });
});

describe("listMessages", () => {
  it("returns the latest page oldest-first, with media attached", async () => {
    const p = await listMessages(a.userId, a.convo, { limit: 5 });
    expect(p.messages).toHaveLength(5);
    expect(p.hasOlder).toBe(true);
    expect(p.hasNewer).toBe(false);
    const ms = p.messages.map((m) => m.sentAtMs);
    expect(ms).toEqual([...ms].sort((x, y) => x - y));
    const photo = p.messages.find((m) => m.kind === "media")!;
    expect(photo.media).toHaveLength(1);
    expect(photo.media[0].mediaId).toBeTruthy();
    expect(photo.media[0].mime).toBe("image/jpeg");
    expect(p.messages.find((m) => m.kind === "voice")!.media).toEqual([]);
  });

  it("pages backwards without gaps or overlap", async () => {
    const p1 = await listMessages(a.userId, a.convo, { limit: 5 });
    const f = p1.messages[0];
    const p2 = await listMessages(a.userId, a.convo, { limit: 5, before: { ms: f.sentAtMs, id: f.id } });
    const p3 = await listMessages(a.userId, a.convo, { limit: 5, before: { ms: p2.messages[0].sentAtMs, id: p2.messages[0].id } });
    const all = [...p3.messages, ...p2.messages, ...p1.messages];
    expect(new Set(all.map((m) => m.id)).size).toBe(14);
    expect(p3.hasOlder).toBe(false);
    expect(p2.hasNewer).toBe(true);
  });

  it("returns the first page for the Oldest jump, then pages forward to the end", async () => {
    const all = (await listMessages(a.userId, a.convo, { limit: 1000 })).messages;
    const p = await listMessages(a.userId, a.convo, { first: true, limit: 3 });
    expect(p.messages.map((m) => m.id)).toEqual(all.slice(0, 3).map((m) => m.id));
    expect(p).toMatchObject({ hasOlder: false, hasNewer: all.length > 3 });
    const last = p.messages.at(-1)!;
    const next = await listMessages(a.userId, a.convo, { after: { ms: last.sentAtMs, id: last.id }, limit: 1000 });
    expect([...p.messages, ...next.messages].map((m) => m.id)).toEqual(all.map((m) => m.id));
    expect((await listMessages(b.userId, a.convo, { first: true })).messages).toEqual([]);
  });

  it("returns a window around a message", async () => {
    const [hit] = (await keywordSearch(a.userId, { terms: ["pineapple"] }, { conversationId: a.convo })).hits;
    const p = await listMessages(a.userId, a.convo, { around: hit.id, limit: 6 });
    expect(p.messages.some((m) => m.id === hit.id)).toBe(true);
    expect(p.messages.length).toBeLessThanOrEqual(7);
    expect(p.hasOlder && p.hasNewer).toBe(true);
  });
});

describe("tenancy", () => {
  it("never shows another user's conversation, messages or search hits", async () => {
    expect(await getConversation(a.userId, b.convo)).toBeNull();
    expect((await listMessages(a.userId, b.convo)).messages).toEqual([]);
    expect((await keywordSearch(a.userId, { terms: ["pineapple"] })).hits.every((h) => h.conversationId === a.convo)).toBe(true);
    expect((await keywordSearch(a.userId, { terms: ["pineapple"] }, { conversationId: b.convo })).hits.length).toBe(0);
  });
});

describe("GET /api/media/[id]", () => {
  const mediaIdOf = async (userId: string) => String((await getPool().query("select id from media where user_id = $1", [userId])).rows[0].id);
  const get = (id: string, range?: string) =>
    GET(new Request(`http://localhost/api/media/${id}`, { headers: range ? { range } : {} }), { params: Promise.resolve({ id }) });

  it("requires sign-in", async () => {
    session.userId = null;
    expect((await get(await mediaIdOf(a.userId))).status).toBe(401);
  });

  it("serves own files with safe headers and supports Range", async () => {
    session.userId = a.userId;
    const id = await mediaIdOf(a.userId);
    const full = await get(id);
    expect(full.status).toBe(200);
    expect(full.headers.get("content-type")).toBe("image/jpeg");
    expect(full.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await full.arrayBuffer())).toEqual(PHOTO);

    const part = await get(id, "bytes=2-4");
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-4/10");
    expect((await part.text())).toBe("234");

    expect((await get(id, "bytes=-3")).headers.get("content-range")).toBe("bytes 7-9/10");
    expect((await get(id, "bytes=50-60")).status).toBe(416);
  });

  it("404s for another user's file and for malformed ids", async () => {
    session.userId = a.userId;
    expect((await get(await mediaIdOf(b.userId))).status).toBe(404);
    expect((await get("../../etc/passwd")).status).toBe(404);
  });
});

describe("media gallery", () => {
  it("lists a chat's media newest-first with counts, filters and tenancy", async () => {
    const { listConversationMedia, galleryCounts } = await import("@/server/data/messages");
    const all = await listConversationMedia(a.userId, a.convo);
    expect(all.items).toHaveLength(1);
    expect(all.items[0].mime).toBe("image/jpeg");
    expect((await listConversationMedia(a.userId, a.convo, { kind: "video" })).items).toEqual([]);
    expect((await listConversationMedia(a.userId, b.convo)).items).toEqual([]); // other user's chat
    expect(await galleryCounts(a.userId, a.convo)).toMatchObject({ image: 1, video: 0, audio: 0, missing: 0 });
    expect(await galleryCounts(a.userId, b.convo)).toMatchObject({ image: 0, missing: 0 });
  });

  it("pages with a cursor and reports media that is still missing", async () => {
    const { listConversationMedia, galleryCounts } = await import("@/server/data/messages");
    const user = await makeUser("gallery", { approved: true });
    const photos: FixtureBackup = {
      friends: { sam: "Sam" },
      conversations: {
        sam: [1, 2, 3, 4].map((n) => ({ from: "sam", ms: T0 + n * 1000, type: "MEDIA", saved: true, mediaIds: [`b~P${n}`] })),
      },
      media: { "b~P1": Buffer.from("one"), "b~P2": Buffer.from("two"), "b~P3": Buffer.from("three") }, // P4's file is not in the backup
    };
    const file = path.join(dir, "gallery.zip");
    await writeBackupZip(file, photos);
    const imp = await createImport(user.id, { filename: "g.zip", source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
    await scanBackup(user.id, imp.id, file);
    await commitBackup(user.id, imp.id, file, ["sam"]);
    const convo = (await listConversations(user.id))[0].id;

    const p1 = await listConversationMedia(user.id, convo, { limit: 2 });
    expect(p1.items).toHaveLength(2);
    expect(p1.hasMore).toBe(true);
    const p2 = await listConversationMedia(user.id, convo, { limit: 2, cursor: p1.items[1].cursor });
    expect(p2.items).toHaveLength(1);
    expect(p2.hasMore).toBe(false);
    const ms = [...p1.items, ...p2.items].map((i) => i.sentAtMs);
    expect(ms).toEqual([...ms].sort((x, y) => y - x));
    expect(new Set([...p1.items, ...p2.items].map((i) => i.mediaId)).size).toBe(3);
    expect(await galleryCounts(user.id, convo)).toMatchObject({ image: 3, missing: 1 });
  });
});
