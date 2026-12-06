import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { setTimeout as sleep } from "node:timers/promises";
import { listConversations } from "@/server/data/conversations";
import { createImport } from "@/server/data/imports";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { getPool } from "@/server/db";
import { writeBackupZip } from "../support/backup-fixture";
import { fakeDeps } from "../support/fake-ai";
import { makeUser, resetDb } from "../support/tenancy";

const session = vi.hoisted(() => ({ userId: null as string | null }));
const slow = vi.hoisted(() => ({ on: false }));
vi.mock("@/auth", () => ({ auth: async () => (session.userId ? { user: { id: session.userId } } : null) }));
vi.mock("@/server/data/api-keys", async (orig) => ({
  ...(await orig<typeof import("@/server/data/api-keys")>()),
  buildDeps: async () => {
    const d = fakeDeps({
      chat: (t) =>
        t.step === 0 ? { text: "Checking the plant.", calls: [{ name: "search_messages", args: { query: "plant" } }] }
        : { text: `The plant fell over [#${/#(\d+) \[/.exec(JSON.stringify(t.messages))?.[1]}].` },
    });
    const llm = d.llm!;
    const chat = llm.chat.bind(llm);
    llm.chat = async (...a) => {
      if (slow.on) await new Promise((r) => setTimeout(r, 500));
      return chat(...a);
    };
    return d;
  },
}));

const { POST, GET } = await import("@/app/api/ask/route");
const { POST: STOP } = await import("@/app/api/ask/stop/route");
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-askroute-"));
});

const call = (body: unknown) => POST(new Request("http://localhost/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
const view = async (threadId: string) => (await GET(new Request(`http://localhost/api/ask?thread=${threadId}`))).json();
async function until(threadId: string) {
  for (let i = 0; i < 100; i++) {
    const v = await view(threadId);
    if (v.run && v.run.status !== "running") return v;
    await sleep(50);
  }
  throw new Error("run did not finish");
}

async function setup(login: string) {
  await resetDb();
  const user = await makeUser(login, { approved: true });
  session.userId = user.id;
  const file = path.join(dir, `${login}.zip`);
  await writeBackupZip(file, { friends: { alex: "Alex" }, conversations: { alex: [{ from: "alex", ms: Date.UTC(2026, 0, 2), content: "my cat knocked over the plant again" }] } });
  const imp = await createImport(user.id, { filename: `${login}.zip`, source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  await scanBackup(user.id, imp.id, file);
  await commitBackup(user.id, imp.id, file, ["alex"]);
  return { user, convo: (await listConversations(user.id))[0].id };
}

describe("/api/ask", () => {
  it("refuses anonymous and unapproved users, and malformed requests", async () => {
    await resetDb();
    session.userId = null;
    expect((await call({ scope: { kind: "all" }, question: "hi" })).status).toBe(401);
    expect((await GET(new Request("http://localhost/api/ask?running=1"))).status).toBe(401);
    const pending = await makeUser("pending-one", { approved: false });
    session.userId = pending.id;
    expect((await call({ scope: { kind: "all" }, question: "hi" })).status).toBe(401);
    const ok = await makeUser("approved-one", { approved: true });
    session.userId = ok.id;
    expect((await call({ scope: { kind: "nope" }, question: "hi" })).status).toBe(400);
    expect((await call({ scope: { kind: "all" } })).status).toBe(400);
    expect((await GET(new Request("http://localhost/api/ask?thread=nope"))).status).toBe(400);
  });

  it("starts in the background, reports progress, and finishes with the stored answer", async () => {
    const { user, convo } = await setup("runner");
    const res = await call({ scope: { kind: "chat", conversationId: convo }, question: "what fell over?" });
    expect(res.status).toBe(200);
    const { threadId } = await res.json();
    const v = await until(threadId);
    expect(v.run.status).toBe("done");
    expect(v.run.events.map((e: { type: string }) => e.type)).toEqual(["note", "step", "step"]);
    expect(v.message).toMatchObject({ role: "assistant", content: "The plant fell over [1]." });
    expect(v.message.sources[0].text).toContain("knocked over the plant");
    expect((await getPool().query("select count(*)::int n from ask_messages where user_id = $1", [user.id])).rows[0].n).toBe(2);
    expect(await (await GET(new Request("http://localhost/api/ask?running=1"))).json()).toEqual({ threads: [] });
  });

  it("keeps the scope a thread started with, ignoring a different one on a follow-up", async () => {
    const { convo } = await setup("scoped");
    const { threadId } = await (await call({ scope: { kind: "chat", conversationId: convo }, question: "first" })).json();
    await until(threadId);
    const again = await (await call({ threadId, scope: { kind: "all" }, question: "second" })).json();
    expect(again.threadId).toBe(threadId);
    await until(threadId);
    const scopes = (await getPool().query("select scope from ask_threads where id = $1", [threadId])).rows[0].scope;
    expect(scopes).toEqual({ kind: "chat", conversationId: convo });
  });

  it("answers 409 while a thread is researching, stops on request, and other users cannot see or stop it", async () => {
    const { convo } = await setup("busy");
    slow.on = true;
    const { threadId } = await (await call({ scope: { kind: "chat", conversationId: convo }, question: "slow one" })).json();
    expect((await view(threadId)).run.status).toBe("running");
    expect((await call({ threadId, scope: { kind: "all" }, question: "again" })).status).toBe(409);
    expect(await (await GET(new Request("http://localhost/api/ask?running=1"))).json()).toEqual({ threads: [threadId] });

    const mallory = await makeUser("mallory", { approved: true });
    const mine = session.userId;
    session.userId = mallory.id;
    expect(await (await STOP(new Request("http://localhost/api/ask/stop", { method: "POST", body: JSON.stringify({ threadId }) }))).json()).toEqual({ stopped: false });
    expect((await view(threadId)).run).toBeNull();
    session.userId = mine;

    expect(await (await STOP(new Request("http://localhost/api/ask/stop", { method: "POST", body: JSON.stringify({ threadId }) }))).json()).toEqual({ stopped: true });
    const v = await until(threadId);
    expect(v.run.status).toBe("stopped");
    expect(v.message).toBeNull();
    // the question stays; a new question can be asked
    slow.on = false;
    expect((await call({ threadId, scope: { kind: "all" }, question: "retry" })).status).toBe(200);
    await until(threadId);
  });

  it("marks a run the server no longer knows about as interrupted", async () => {
    const { user, convo } = await setup("restart");
    const { threadId } = await (await call({ scope: { kind: "chat", conversationId: convo }, question: "x" })).json();
    await until(threadId);
    await getPool().query("update ask_runs set status = 'running', finished_at = null where thread_id = $1", [threadId]);
    const v = await view(threadId);
    expect(v.run.status).toBe("error");
    expect(v.run.error).toMatch(/restarted/i);
    void user;
  });

  it("reports an invalid request as a 400 with a reason", async () => {
    await resetDb();
    const user = await makeUser("erroring", { approved: true });
    session.userId = user.id;
    const res = await call({ scope: { kind: "chat", conversationId: "00000000-0000-0000-0000-000000000000" }, question: "x" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/not found/i);
  });
});

describe("retry", () => {
  it("answers the last unanswered question again without adding a duplicate", async () => {
    const { convo } = await setup("retrier");
    slow.on = true;
    const { threadId } = await (await call({ scope: { kind: "chat", conversationId: convo }, question: "what fell over?" })).json();
    await STOP(new Request("http://localhost/api/ask/stop", { method: "POST", body: JSON.stringify({ threadId }) }));
    expect((await until(threadId)).run.status).toBe("stopped");
    slow.on = false;
    expect((await call({ threadId, retry: true })).status).toBe(200);
    const v = await until(threadId);
    expect(v.message).toMatchObject({ role: "assistant", content: "The plant fell over [1]." });
    const rows = (await getPool().query("select role from ask_messages where thread_id = $1 order by id", [threadId])).rows.map((r) => r.role);
    expect(rows).toEqual(["user", "assistant"]);
    // nothing left to retry now
    expect((await call({ threadId, retry: true })).status).toBe(400);
  });
});
