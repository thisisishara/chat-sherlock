import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { listConversations } from "@/server/data/conversations";
import { createImport } from "@/server/data/imports";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { keywordSearch } from "@/server/search/keyword";
import { parseQuery } from "@/server/search/parse";
import { writeBackupZip, type FixtureBackup } from "../support/backup-fixture";
import { makeUser, resetDb } from "../support/tenancy";

const T0 = Date.UTC(2026, 0, 2, 10);
const DAY = 86_400_000;
const lines = (start: number, rows: [string, string][]) => rows.map(([who, content], i) => ({ from: who, me: who === "me_user", ms: start + i * 20_000, content }));

const backup: FixtureBackup = {
  friends: { alex: "Alex" },
  conversations: {
    alex: [
      ...lines(T0, [
        ["me_user", "Estoy hablando con mi abuela sobre la película"],
        ["alex", "¡Qué bien! ¿Cómo está ella?"],
        ["me_user", "Está bien, gracias. Hablar con ella es genial"],
        ["alex", "100% sure about the pineapple pizza"],
        ["me_user", "pineapples are fruit, not pizza toppings"],
        ["alex", "wild_card_x here"],
      ]),
      ...lines(T0 + 40 * DAY, [["alex", "the hiking trip was amazing"], ["me_user", "Hiking again next weekend?"]]),
    ],
  },
};

let dir: string;
let user: { id: string };
let convo: string;
beforeAll(async () => {
  await resetDb();
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-search-"));
  const u = await makeUser("searcher", { approved: true });
  user = u;
  const file = path.join(dir, "b.zip");
  await writeBackupZip(file, backup);
  const imp = await createImport(u.id, { filename: "b.zip", source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  await scanBackup(u.id, imp.id, file);
  await commitBackup(u.id, imp.id, file, ["alex"]);
  convo = (await listConversations(u.id))[0].id;
});

const find = async (q: string, f = {}, extra: object = {}) => {
  const p = parseQuery(q);
  return keywordSearch(user.id, { terms: p.terms, exclude: p.exclude, ...extra }, f);
};
const bodies = (r: Awaited<ReturnType<typeof find>>) => r.hits.map((h) => h.body);

describe("keyword search", () => {
  it("matches partial words anywhere in a word", async () => {
    const r = await find("habl");
    expect(bodies(r)).toEqual(expect.arrayContaining([expect.stringContaining("hablando"), expect.stringContaining("Hablar")]));
    expect(r.total).toBe(2);
    expect((await find("ineappl")).total).toBe(2); // inside a word
  });

  it("ignores accents and case in both directions", async () => {
    expect((await find("pelicula")).total).toBe(1); // typed without accent, stored with
    expect((await find("está")).total).toBe(2); // typed with accent: "está"/"Está", and also finds "esta"-spelled text
    expect((await find("ESTOY")).total).toBe(1);
    expect((await find("cómo")).total).toBe(1);
    expect((await find("como")).total).toBe(1);
  });

  it("requires every term, supports phrases and exclusions", async () => {
    expect((await find("pineapple pizza")).total).toBe(2);
    expect((await find("pineapple fruit")).total).toBe(1);
    expect((await find('"pineapple pizza"')).total).toBe(1);
    expect((await find("pineapple -fruit")).total).toBe(1);
    expect((await find("pineapple nonexistentword")).total).toBe(0);
  });

  it("treats %, _ and other punctuation as plain characters", async () => {
    expect((await find("100%")).total).toBe(1);
    expect((await find("wild_card")).total).toBe(1);
    expect((await find("%")).total).toBe(1);
    expect((await find("w_ld")).total).toBe(0); // _ is not a wildcard
  });

  it("ranks whole words above word starts above inner matches", async () => {
    const r = await find("pineapple");
    expect(r.hits[0].body).toContain("pineapples are fruit".slice(0, 0) || "pineapple"); // both match; whole word wins
    expect(r.hits[0].body).toBe("100% sure about the pineapple pizza");
    expect(r.hits[1].body).toBe("pineapples are fruit, not pizza toppings");
    expect(r.hits[0].score).toBeGreaterThan(r.hits[1].score);
  });

  it("'any' mode finds messages with at least one term and ranks more matches first", async () => {
    const r = await find("", {}, {});
    expect(r.total).toBe(0);
    const any = await keywordSearch(user.id, { terms: ["pineapple", "pizza", "fruit"], mode: "any" });
    expect(any.hits[0].body).toBe("pineapples are fruit, not pizza toppings".replace("pineapples", "pineapples")); // 3 terms (one as prefix)
    expect(any.total).toBe(2);
  });

  it("tolerates typos when fuzzy is on", async () => {
    expect((await find("hikng")).total).toBe(0);
    const r = await find("hikng", {}, { fuzzy: true });
    expect(bodies(r).some((b) => b.toLowerCase().includes("hiking"))).toBe(true);
  });

  it("filters by sender, date range and chat; returns neighbouring messages", async () => {
    expect((await find("pizza", { who: "me" })).total).toBe(1);
    expect((await find("pizza", { who: "them" })).total).toBe(1);
    expect((await find("hiking", { fromMs: T0 + 30 * DAY })).total).toBe(2);
    expect((await find("hiking", { toMs: T0 + 30 * DAY })).total).toBe(0);
    expect((await find("pizza", { conversationId: convo })).total).toBe(2);
    const r = await find("sure about");
    expect(r.hits[0].prev).toBe("Está bien, gracias. Hablar con ella es genial");
    expect(r.hits[0].next).toBe("pineapples are fruit, not pizza toppings");
  });

  it("pages results and never returns another user's messages", async () => {
    const p1 = await keywordSearch(user.id, { terms: ["i"] }, {}, { limit: 3, offset: 0 });
    const p2 = await keywordSearch(user.id, { terms: ["i"] }, {}, { limit: 3, offset: 3 });
    expect(p1.hits).toHaveLength(3);
    expect(new Set([...p1.hits, ...p2.hits].map((h) => h.id)).size).toBe(p1.hits.length + p2.hits.length);
    const other = await makeUser("other-searcher", { approved: true });
    expect((await keywordSearch(other.id, { terms: ["pizza"] })).total).toBe(0);
  });
});
