import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runAnalysis } from "@/server/analysis/pipeline";
import { listConversations } from "@/server/data/conversations";
import { createImport } from "@/server/data/imports";
import { getPool } from "@/server/db";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { runSearch } from "@/server/search";
import { writeBackupZip, type FixtureBackup } from "../support/backup-fixture";
import { fakeDeps } from "../support/fake-ai";
import { makeUser, resetDb } from "../support/tenancy";

const T0 = Date.UTC(2026, 0, 2, 10);
const lines = (start: number, rows: [string, string][]) => rows.map(([who, content], i) => ({ from: who, me: who === "me_user", ms: start + i * 20_000, content }));

const backup: FixtureBackup = {
  friends: { alex: "Alex" },
  conversations: {
    alex: [
      ...lines(T0, [
        ["me_user", "want to go hiking up the mountain this weekend"],
        ["alex", "yes the mountain trail sounds great"],
        ["me_user", "pack sandwiches and water"],
      ]),
      ...lines(T0 + 86_400_000, [
        ["alex", "my cat knocked over the plant again"],
        ["me_user", "classic cat chaos"],
        ["alex", "she is a menace to every plant"],
      ]),
    ],
  },
};

let dir: string;
let userId: string;
let otherId: string;
beforeAll(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-hybrid-"));
  const u = await makeUser("hyb", { approved: true });
  userId = u.id;
  otherId = (await makeUser("hyb-other", { approved: true })).id;
  const file = path.join(dir, "b.zip");
  await writeBackupZip(file, backup);
  const imp = await createImport(u.id, { filename: "b.zip", source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  await scanBackup(u.id, imp.id, file);
  await commitBackup(u.id, imp.id, file, ["alex"]);
  const convo = (await listConversations(u.id))[0].id;
  await runAnalysis(u.id, convo, "index", fakeDeps());
});

const params = (q: string, mode: "words" | "meaning" | "both", filters = {}) => ({ q, mode, filters, page: 0 });

describe("runSearch", () => {
  it("words mode: partial words, page info, no embedder needed", async () => {
    const r = await runSearch(userId, params("plan", "words"), null);
    expect(r.hits.map((h) => h.body)).toEqual(expect.arrayContaining(["my cat knocked over the plant again", "she is a menace to every plant"]));
    expect(r.total).toBe(2);
    expect(r.paged).toBe(true);
    expect(r.hits.every((h) => h.via.join() === "words")).toBe(true);
  });

  it("offers similar spellings when exact matches are scarce", async () => {
    const r = await runSearch(userId, params("mountian", "words"), null);
    expect(r.total).toBe(0);
    expect(r.similar.some((h) => h.body.includes("mountain"))).toBe(true);
  });

  it("meaning mode returns individual messages ranked by closeness to the query, with neighbours", async () => {
    const deps = fakeDeps();
    const r = await runSearch(userId, params("cat plant", "meaning"), deps.embedder);
    expect(r.hits[0].body).toBe("my cat knocked over the plant again"); // shares both words
    expect(r.hits[0].via).toEqual(["meaning"]);
    expect(r.hits[0].next).toBe("classic cat chaos");
    expect(r.hits.every((h) => h.body && h.id > 0)).toBe(true);
    expect(r.total).toBeNull();
    // the query and passage lines were embedded, and the usage recorded
    expect((await getPool().query("select count(*)::int n from usage_log where user_id = $1 and kind = 'search-meaning'", [userId])).rows[0].n).toBe(1);
  });

  it("both mode blends the lists and marks messages found by each", async () => {
    const r = await runSearch(userId, params("cat", "both"), fakeDeps().embedder);
    const top = r.hits[0];
    expect(top.body).toContain("cat");
    expect(top.via.sort()).toEqual(["meaning", "words"]);
    expect(new Set(r.hits.map((h) => h.id)).size).toBe(r.hits.length); // no duplicates
  });

  it("falls back to words with a note when there is no embedding key", async () => {
    const r = await runSearch(userId, params("cat", "meaning"), null);
    expect(r.mode).toBe("words");
    expect(r.notes.join(" ")).toMatch(/key/i);
    expect(r.hits.length).toBeGreaterThan(0);
  });

  it("honours sender and date filters in meaning mode, and never crosses users", async () => {
    const mine = await runSearch(userId, params("cat plant", "meaning", { who: "me" }), fakeDeps().embedder);
    expect(mine.hits.every((h) => h.senderIsMe)).toBe(true);
    const early = await runSearch(userId, params("cat plant", "meaning", { toMs: T0 + 60_000 }), fakeDeps().embedder);
    expect(early.hits.every((h) => h.sentAtMs < T0 + 60_000)).toBe(true);
    const other = await runSearch(otherId, params("cat plant", "meaning"), fakeDeps().embedder);
    expect(other.hits).toEqual([]);
  });

  it("returns nothing for an empty query", async () => {
    expect((await runSearch(userId, params("   ", "both"), fakeDeps().embedder)).hits).toEqual([]);
  });
});
