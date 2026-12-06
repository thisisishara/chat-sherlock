import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { phaseCounts, runAnalysis } from "@/server/analysis/pipeline";
import { deleteApiKey, keyStatus, resolveKey, saveApiKey } from "@/server/data/api-keys";
import { estimate, getAnalysisStatus, startAnalysis } from "@/server/data/analysis";
import { listConversations } from "@/server/data/conversations";
import { createImport } from "@/server/data/imports";
import { semanticSearch } from "@/server/data/messages";
import { getPool } from "@/server/db";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { NoKeyError } from "@/server/ai/types";
import { writeBackupZip, type FixtureBackup } from "../support/backup-fixture";
import { fakeDeps, fakeVector } from "../support/fake-ai";
import { ensureAdmin, makeUser, resetDb } from "../support/tenancy";

const T0 = Date.UTC(2026, 0, 2, 10);
const q = (sql: string, p: unknown[] = []) => getPool().query(sql, p);

const chat = (start: number, lines: [string, string][]) => lines.map(([who, content], i) => ({ from: who, me: who === "me_user", ms: start + i * 20_000, content }));

const backup1: FixtureBackup = {
  friends: { alex: "Alex" },
  conversations: {
    alex: [
      ...chat(T0, [["me_user", "want to go hiking up the mountain this weekend?"], ["alex", "yes! the mountain trail sounds great"], ["me_user", "pack sandwiches and water"]]),
      ...chat(T0 + 86_400_000, [["alex", "my cat knocked over the plant again"], ["me_user", "classic cat chaos"]]),
      { from: "alex", ms: T0 + 90_000_000, type: "MEDIA", content: "" },
    ],
  },
};

let dir: string;
async function load(userId: string, b: FixtureBackup, name: string) {
  const file = path.join(dir, `${name}.zip`);
  await writeBackupZip(file, b);
  const imp = await createImport(userId, { filename: `${name}.zip`, source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  await scanBackup(userId, imp.id, file);
  await commitBackup(userId, imp.id, file, ["alex"]);
  return (await listConversations(userId))[0].id;
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-analysis-"));
});

describe("analysis pipeline", () => {
  it("windows, embeds, extracts and writes a dossier — then only processes new messages", async () => {
    await resetDb();
    const user = await makeUser("analyst", { approved: true });
    const convo = await load(user.id, backup1, "a1");

    const before = await estimate(user.id, convo);
    expect(before.newMessages).toBe(5);
    expect(before.embedTokens).toBeGreaterThan(0);

    const deps = fakeDeps();
    await runAnalysis(user.id, convo, "full", deps);

    const st = await getAnalysisStatus(user.id, convo);
    expect(st).toMatchObject({ status: "completed", depth: "full", windows: 2, embedded: 2, extracted: 2, hasDossier: true, pendingMessages: 0 });
    expect(st.events).toBe(1); // second batch proposes the same event → de-duplicated by similarity
    expect(st.entities).toBe(1); // same entity name → merged
    expect((await q("select count(*)::int n from usage_log where user_id = $1", [user.id])).rows[0].n).toBeGreaterThanOrEqual(4);
    const ev = (await q("select source_message_ids from events where user_id = $1", [user.id])).rows[0];
    expect(ev.source_message_ids.length).toBeGreaterThan(0);

    // semantic search finds the cat window, scoped to this user
    const hits = await semanticSearch(user.id, fakeVector("cat knocked plant"), { limit: 1 });
    expect(hits[0].text).toContain("cat");

    // a second run with nothing new does no work
    const again = fakeDeps();
    await runAnalysis(user.id, convo, "full", again);
    expect(again.calls.embed).toBe(0);
    expect(again.calls.llm).toBe(0);
  });

  it("incremental: a later backup only adds windows for new messages", async () => {
    await resetDb();
    const user = await makeUser("incr", { approved: true });
    const convo = await load(user.id, backup1, "b1");
    await runAnalysis(user.id, convo, "index", fakeDeps());
    expect((await getAnalysisStatus(user.id, convo)).windows).toBe(2);

    const later: FixtureBackup = { ...backup1, conversations: { alex: [...backup1.conversations.alex, ...chat(T0 + 3 * 86_400_000, [["alex", "dinner at the new ramen place?"], ["me_user", "ramen sounds perfect"]])] } };
    await load(user.id, later, "b2");
    expect((await estimate(user.id, convo)).newMessages).toBe(2);
    const deps = fakeDeps();
    await runAnalysis(user.id, convo, "index", deps);
    const st = await getAnalysisStatus(user.id, convo);
    expect(st.windows).toBe(3);
    expect(st.embedded).toBe(3);
    expect(deps.calls.llm).toBe(0); // index depth never calls the LLM
  });

  it("an index run keeps a fully analysed chat labelled full unless it leaves unextracted passages", async () => {
    await resetDb();
    const user = await makeUser("depth", { approved: true });
    const convo = await load(user.id, backup1, "d1");
    await runAnalysis(user.id, convo, "full", fakeDeps());
    await runAnalysis(user.id, convo, "index", fakeDeps()); // nothing new
    expect(await getAnalysisStatus(user.id, convo)).toMatchObject({ depth: "full", pendingMessages: 0 });

    const later: FixtureBackup = { ...backup1, conversations: { alex: [...backup1.conversations.alex, ...chat(T0 + 3 * 86_400_000, [["alex", "dinner at the new ramen place?"], ["me_user", "ramen sounds perfect"]])] } };
    await load(user.id, later, "d2");
    await runAnalysis(user.id, convo, "index", fakeDeps()); // new passage, embedded but not extracted
    expect((await getAnalysisStatus(user.id, convo)).depth).toBe("index");
    await runAnalysis(user.id, convo, "full", fakeDeps());
    expect(await getAnalysisStatus(user.id, convo)).toMatchObject({ depth: "full", extracted: 3 });
  });

  it("keeps working when the model replies with junk for a batch", async () => {
    await resetDb();
    const user = await makeUser("junk", { approved: true });
    const convo = await load(user.id, backup1, "c1");
    await runAnalysis(user.id, convo, "full", fakeDeps({ llmReply: () => ({ events: "nope" }) }));
    const st = await getAnalysisStatus(user.id, convo);
    expect(st.status).toBe("completed");
    expect(st.extracted).toBe(2); // marked so it won't loop forever
    expect(st.events).toBe(0);
  });

  it("records a failure and can resume where it stopped", async () => {
    await resetDb();
    const user = await makeUser("flaky", { approved: true });
    const convo = await load(user.id, backup1, "d1");
    const bad = fakeDeps();
    bad.embedder!.embed = async () => {
      throw new Error("provider exploded");
    };
    await expect(runAnalysis(user.id, convo, "index", bad)).rejects.toThrow("provider exploded");
    expect(await getAnalysisStatus(user.id, convo)).toMatchObject({ status: "failed", error: "provider exploded", windows: 2, embedded: 0 });
    await runAnalysis(user.id, convo, "index", fakeDeps());
    expect(await getAnalysisStatus(user.id, convo)).toMatchObject({ status: "completed", windows: 2, embedded: 2 });
  });

  it("never lets one user see another's windows", async () => {
    await resetDb();
    const a = await makeUser("iso-a", { approved: true });
    const b = await makeUser("iso-b", { approved: true });
    const ca = await load(a.id, backup1, "e1");
    await load(b.id, backup1, "e2");
    await runAnalysis(a.id, ca, "index", fakeDeps());
    expect(await semanticSearch(b.id, fakeVector("hiking mountain"))).toEqual([]);
    expect((await getAnalysisStatus(b.id, ca)).windows).toBe(0);
  });
});

describe("progress", () => {
  it("is absolute: a resumed run continues the same bar instead of restarting at zero", async () => {
    await resetDb();
    const user = await makeUser("resume", { approved: true });
    const convo = await load(user.id, backup1, "g1");
    await runAnalysis(user.id, convo, "index", fakeDeps());
    expect(await phaseCounts(getPool(), convo, "embedding")).toEqual({ total: 2, done: 2 });
    expect(await phaseCounts(getPool(), convo, "extracting")).toEqual({ total: 2, done: 0 });
    // a previous full run already read one passage, then the worker restarted
    await q("update windows set extracted_at = now() where id = (select min(id) from windows where conversation_id = $1)", [convo]);
    expect(await phaseCounts(getPool(), convo, "extracting")).toEqual({ total: 2, done: 1 });
    await runAnalysis(user.id, convo, "full", fakeDeps());
    expect(await phaseCounts(getPool(), convo, "extracting")).toEqual({ total: 2, done: 2 });
  });
});

describe("startAnalysis and keys", () => {
  it("refuses to queue without a usable key, then queues once", async () => {
    await resetDb();
    const admin = await ensureAdmin();
    const user = await makeUser("plain", { approved: true });
    const convo = await load(user.id, backup1, "f1");

    // plain user: shared key exists in env but is not allowed for them
    await expect(startAnalysis(user, convo, "index")).rejects.toBeInstanceOf(NoKeyError);
    expect((await q("select count(*)::int n from jobs where kind = 'analysis.run'")).rows[0].n).toBe(0);

    // their own key works
    await saveApiKey(user.id, "openai", "sk-user-own-key-0123456789");
    expect((await resolveKey(user, "openai")).source).toBe("own");
    await startAnalysis(user, convo, "index");
    await expect(startAnalysis(user, convo, "index")).rejects.toThrow(/already running/);
    expect((await q("select count(*)::int n from jobs where kind = 'analysis.run'")).rows[0].n).toBe(1);

    await deleteApiKey(user.id, "openai");
    expect((await keyStatus(user)).find((k) => k.provider === "openai")).toMatchObject({ hasOwn: false, sharedAvailable: true, sharedAllowed: false });
    expect(admin.role).toBe("admin");
  });

  it("stores keys encrypted and the admin may always use the shared key", async () => {
    await resetDb();
    const admin = await ensureAdmin();
    expect((await resolveKey(admin, "openai")).source).toBe("shared");
    await saveApiKey(admin.id, "openai", "sk-secret-plaintext-0123456789");
    const raw = (await q("select ciphertext from user_api_keys where user_id = $1", [admin.id])).rows[0].ciphertext as Buffer;
    expect(raw.toString("utf8")).not.toContain("secret-plaintext");
    expect((await resolveKey(admin, "openai")).key).toBe("sk-secret-plaintext-0123456789");
    await expect(saveApiKey(admin.id, "openai", "short")).rejects.toThrow();
  });
});
