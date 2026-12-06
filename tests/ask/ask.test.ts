import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { runAnalysis } from "@/server/analysis/pipeline";
import { runAsk } from "@/server/ask/answer";
import type { Scope } from "@/server/ask/types";
import { chunkMessages, periodBounds } from "@/server/ask/format";
import { getThread } from "@/server/data/ask";
import { listConversations } from "@/server/data/conversations";
import { createImport } from "@/server/data/imports";
import { getPool } from "@/server/db";
import { commitBackup } from "@/server/importer/commit";
import { scanBackup } from "@/server/importer/scan";
import { writeBackupZip, type FixtureBackup } from "../support/backup-fixture";
import { fakeDeps, type ChatReply, type ChatTurn } from "../support/fake-ai";
import { buildCtx, finalizeCitations } from "@/server/ask/answer";
import type { AskEvent } from "@/server/ask/types";
import { toolByName } from "@/server/ask/tools";
import { makeUser, resetDb } from "../support/tenancy";

const D1 = Date.UTC(2026, 0, 2, 10);
const D2 = D1 + 30 * 86_400_000; // a month later
const q = (sql: string, p: unknown[] = []) => getPool().query(sql, p);
const chat = (start: number, lines: [string, string][]) => lines.map(([who, content], i) => ({ from: who, me: who === "me_user", ms: start + i * 20_000, content }));

const small: FixtureBackup = {
  friends: { alex: "Alex" },
  conversations: {
    alex: [
      ...chat(D1, [["me_user", "want to go hiking up the mountain this weekend?"], ["alex", "yes! the mountain trail sounds great"], ["me_user", "pack sandwiches and water"]]),
      ...chat(D2, [["alex", "my cat knocked over the plant again"], ["me_user", "classic cat chaos"], ["alex", "she is a menace"]]),
    ],
  },
};

let dir: string;
async function load(userId: string, b: FixtureBackup, name: string) {
  const file = path.join(dir, `${name}.zip`);
  await writeBackupZip(file, b);
  const imp = await createImport(userId, { filename: `${name}.zip`, source: "upload", filePath: file, sizeBytes: 1, status: "uploaded" });
  await scanBackup(userId, imp.id, file);
  await commitBackup(userId, imp.id, file, Object.keys(b.conversations));
  return (await listConversations(userId))[0].id;
}
/** A scripted model: step i runs steps[i]. Reads of earlier tool output are available through lastTool(). */
const script = (steps: ((t: ChatTurn) => ChatReply)[]) => fakeDeps({ chat: (t) => (steps[t.step] ?? (() => ({ text: "done" })))(t) });
const lastTool = (t: ChatTurn) => {
  const m = t.messages.filter((x) => x.role === "tool").at(-1);
  return m && m.role === "tool" ? m.results.map((r) => r.content).join("\n") : "";
};
const idOf = (text: string, needle: string) => Number(new RegExp(`#(\\d+) \\[[^\\]]+\\][^\\n]*${needle}`).exec(text)![1]);
const ask = (userId: string, scope: object, question: string, deps = fakeDeps(), threadId?: string) => runAsk(userId, { threadId, scope, question }, deps);
const toolRun = async (userId: string, scope: Scope, name: string, args: Record<string, unknown>, deps = fakeDeps()) => {
  const ctx = await buildCtx(userId, scope, deps);
  return (await toolByName.get(name)!.run(ctx, args)).text;
};

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), "chat-sherlock-ask-"));
});

describe("format helpers", () => {
  it("chunks by size and never mixes conversations", () => {
    const m = (id: number, c: string) => ({ id, conversationId: c, conversationName: c, sentAtMs: id * 1000, senderIsMe: false, kind: "text", body: "x".repeat(50) });
    const chunks = chunkMessages([m(1, "a"), m(2, "a"), m(3, "a"), m(4, "b")], 200);
    expect(chunks.map((c) => c.messages.map((x) => x.id))).toEqual([[1, 2], [3], [4]]);
  });
  it("period bounds are whole UTC days, end exclusive", () => {
    expect(periodBounds("2026-01-01", "2026-01-01")).toEqual({ fromMs: Date.UTC(2026, 0, 1), toMs: Date.UTC(2026, 0, 2) });
  });
});


const spanish: FixtureBackup = {
  friends: { alex: "Alex", sam: "Sam" },
  conversations: {
    alex: chat(D1, [
      ["alex", "hola! me llamo Alexandra Ruiz, pero dime Alex"],
      ["me_user", "encantado, mi cumpleaños es en marzo"],
      ["alex", "qué bien, el mío es en noviembre. ¡Feliz cumpleaños atrasado!"],
    ]),
    sam: chat(D2, [["sam", "pineapple pizza is the best pizza"], ["me_user", "no way"]]),
  },
};

describe("Ask agent: loop, citations, steps", () => {
  it("researches with tools, cites messages by id and stores the steps", async () => {
    await resetDb();
    const user = await makeUser("agent", { approved: true });
    const convo = await load(user.id, small, "a1");
    const deps = script([
      () => ({ calls: [{ name: "search_messages", args: { query: "cat plant" } }] }),
      (t) => ({ text: `The cat knocked over the plant [#${idOf(lastTool(t), "knocked over")}].` }),
    ]);
    const { threadId } = await ask(user.id, { kind: "chat", conversationId: convo }, "what did the cat do?", deps);
    const a = (await getThread(user.id, threadId))!.messages[1];
    expect(a.content).toBe("The cat knocked over the plant [1].");
    expect(a.sources).toHaveLength(1);
    expect(a.sources[0]).toMatchObject({ n: 1, kind: "message", conversationId: convo });
    expect(a.sources[0].text).toMatch(/▶ \[[^\]]+\] (Alex|Me): my cat knocked over the plant again/);
    expect(a.sources[0].text).toContain("classic cat chaos"); // one line of context after
    expect(a.steps).toHaveLength(1);
    expect(a.steps[0]).toMatchObject({ tool: "search_messages", ok: true });
    expect(a.steps[0].headline).toMatch(/match/);
    expect(a).toMatchObject({ provider: "openai", model: "fake-llm", keySource: "shared" });
    expect((await q("select count(*)::int n from usage_log where user_id = $1 and kind = 'ask'", [user.id])).rows[0].n).toBe(1);
    // the model is told who it is working for and which chats exist
    expect(deps.calls.chats[0].system).toContain("Alex (Snapchat username: alex)");
    expect(deps.calls.chats[0].tools.map((t) => t.name)).toEqual(expect.arrayContaining(["search_messages", "read_messages", "count_messages", "conversation_overview"]));
  });

  it("drops citations to messages the agent never read", async () => {
    await resetDb();
    const user = await makeUser("fab", { approved: true });
    const convo = await load(user.id, small, "a2");
    const deps = script([
      () => ({ calls: [{ name: "search_messages", args: { query: "plant" } }] }),
      (t) => ({ text: `Real [#${idOf(lastTool(t), "knocked")}] but invented [#999999].` }),
    ]);
    const { threadId } = await ask(user.id, { kind: "chat", conversationId: convo }, "plant?", deps);
    const a = (await getThread(user.id, threadId))!.messages[1];
    expect(a.content).toBe("Real [1] but invented.");
    expect(a.sources).toHaveLength(1);
  });

  it("recovers from tool errors and bad tool names", async () => {
    await resetDb();
    const user = await makeUser("err", { approved: true });
    const convo = await load(user.id, small, "a3");
    const deps = script([
      () => ({ calls: [{ name: "does_not_exist", args: {} }, { name: "search_messages", args: {} }, { name: "read_messages", args: { around_message_id: 123456789 } }] }),
      (t) => ({ text: lastTool(t).includes("Unknown tool") && lastTool(t).includes("`query` is required") ? "recovered" : "bad" }),
    ]);
    const { threadId } = await ask(user.id, { kind: "chat", conversationId: convo }, "x", deps);
    const a = (await getThread(user.id, threadId))!.messages[1];
    expect(a.content).toBe("recovered");
    expect(a.steps.map((s) => s.ok)).toEqual([false, false, false]);
  });

  it("refuses to repeat an identical call, and wraps up when the step budget is spent", async () => {
    await resetDb();
    const user = await makeUser("budget", { approved: true });
    const convo = await load(user.id, small, "a4");
    let n = 0;
    const deps = fakeDeps({ chat: (t) => (t.tools.length === 0 ? { text: "Final answer with what I have." } : { calls: [{ name: "search_messages", args: { query: n++ < 2 ? "cat" : `cat${n}` } }] }) });
    const { threadId } = await ask(user.id, { kind: "chat", conversationId: convo }, "loop forever", deps);
    const a = (await getThread(user.id, threadId))!.messages[1];
    expect(a.content).toBe("Final answer with what I have.");
    expect(deps.calls.chats.at(-1)!.tools).toHaveLength(0);
    expect(deps.calls.chats.length).toBe(14);
    expect(a.steps.some((s) => s.headline === "repeated call")).toBe(true);
  });

  it("reviews its draft after a real investigation; the review can reopen the research or just revise", async () => {
    await resetDb();
    const user = await makeUser("review", { approved: true });
    const convo = await load(user.id, small, "a7");
    // draft -> review -> (tool call, as the review found a gap) -> final
    const deps = fakeDeps({
      chat: (t) =>
        t.step < 3 ? { calls: [{ name: "search_messages", args: { query: ["cat", "plant", "hiking"][t.step] } }] }
        : t.step === 3 ? { text: "draft: could not find it" }
        : t.step === 4 ? { calls: [{ name: "run_sql", args: { query: "select id, body from messages where body_norm like '%menace%'" } }] }
        : { text: "final after more research" },
    });
    const { threadId } = await ask(user.id, { kind: "chat", conversationId: convo }, "anything?", deps);
    const a = (await getThread(user.id, threadId))!.messages[1];
    expect(a.content).toBe("final after more research");
    expect(a.steps.map((s) => s.tool)).toEqual(["search_messages", "search_messages", "search_messages", "note", "run_sql"]);
    const reviewTurn = deps.calls.chats[4];
    expect(reviewTurn.tools.length).toBeGreaterThan(0); // the review may call tools
    expect(JSON.stringify(reviewTurn.messages.at(-1))).toContain("Before this goes to the user");
    expect(JSON.stringify(reviewTurn.messages.at(-2))).toContain("draft: could not find it");
    // review that simply restates the answer
    const same = fakeDeps({ chat: (t) => (t.step < 3 ? { calls: [{ name: "search_messages", args: { query: ["cat", "plant", "hiking"][t.step] } }] } : { text: t.step === 3 ? "draft" : "revised" }) });
    const second = await ask(user.id, { kind: "chat", conversationId: convo }, "again?", same);
    expect((await getThread(user.id, second.threadId))!.messages[1].content).toBe("revised");
    // a quick lookup (fewer than three tool calls) is not reviewed
    const quick = script([() => ({ calls: [{ name: "count_messages", args: {} }] }), () => ({ text: "six" })]);
    await ask(user.id, { kind: "chat", conversationId: convo }, "how many?", quick);
    expect(quick.calls.chats).toHaveLength(2);
  });

  it("streams progress events: start, narration, each step running then done", async () => {
    await resetDb();
    const user = await makeUser("stream", { approved: true });
    const convo = await load(user.id, small, "a8");
    const deps = script([
      () => ({ text: "Looking for the cat.", calls: [{ name: "search_messages", args: { query: "cat" } }, { name: "count_messages", args: {} }] }),
      () => ({ text: "The cat did it." }),
    ]);
    const events: AskEvent[] = [];
    const { threadId } = await runAsk(user.id, { scope: { kind: "chat", conversationId: convo }, question: "cat?" }, deps, { onEvent: (e) => events.push(e) });
    expect(events[0]).toEqual({ type: "note", text: "Looking for the cat." });
    const running = events.filter((e) => e.type === "step" && e.state === "running");
    const done = events.filter((e) => e.type === "step" && e.state === "done");
    expect(running).toHaveLength(2);
    expect(done.map((e) => e.type === "step" && e.id).sort()).toEqual(running.map((e) => e.type === "step" && e.id).sort());
    expect(done.every((e) => e.type === "step" && e.state === "done" && e.ok && e.headline.length > 0)).toBe(true);
    // the narration is saved with the steps so the finished answer can show it too
    const a = (await getThread(user.id, threadId))!.messages[1];
    expect(a.steps.map((s) => s.tool)).toEqual(["note", "search_messages", "count_messages"]);
  });

  it("stops when the client goes away, and keeps the question", async () => {
    await resetDb();
    const user = await makeUser("abort", { approved: true });
    const convo = await load(user.id, small, "a9");
    const ac = new AbortController();
    const deps = fakeDeps({ chat: (t) => { if (t.step === 1) ac.abort(); return { calls: [{ name: "search_messages", args: { query: `cat${t.step}` } }] }; } });
    await expect(runAsk(user.id, { scope: { kind: "chat", conversationId: convo }, question: "cat?" }, deps, { signal: ac.signal })).rejects.toThrow("Stopped");
    expect(deps.calls.chats.length).toBeLessThanOrEqual(2);
    const t = (await listConversations(user.id)) && (await q("select role from ask_messages where user_id = $1 order by id", [user.id])).rows.map((r) => r.role);
    expect(t).toEqual(["user"]);
  });

  it("sends earlier turns, with the messages they cited, to the next question", async () => {
    await resetDb();
    const user = await makeUser("mem", { approved: true });
    const convo = await load(user.id, small, "a5");
    const first = script([
      () => ({ calls: [{ name: "search_messages", args: { query: "hiking" } }] }),
      (t) => ({ text: `You planned a hike [#${idOf(lastTool(t), "hiking")}].` }),
    ]);
    const { threadId } = await ask(user.id, { kind: "chat", conversationId: convo }, "what did we plan?", first);
    const second = script([() => ({ text: "ok" })]);
    await ask(user.id, { kind: "chat", conversationId: convo }, "and who agreed?", second, threadId);
    const sent = second.calls.chats[0].messages;
    expect(sent.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(JSON.stringify(sent[0])).toContain("what did we plan");
    expect(JSON.stringify(sent[1])).toContain("Messages I cited: #");
    expect(JSON.stringify(sent[1])).not.toContain("[1]");
  });

  it("rejects a conversation that belongs to someone else", async () => {
    await resetDb();
    const a = await makeUser("owner", { approved: true });
    const b = await makeUser("intruder", { approved: true });
    const convo = await load(a.id, small, "a6");
    await expect(ask(b.id, { kind: "chat", conversationId: convo }, "hello")).rejects.toThrow(/not found/i);
    await expect(ask(b.id, { kind: "selection", conversationId: convo, messageIds: [1] }, "hello")).rejects.toThrow(/not found/i);
  });
});

describe("Ask agent: tools and scope", () => {
  it("finds partial words, ignoring accents and case, and exposes both senders", async () => {
    await resetDb();
    const user = await makeUser("tools", { approved: true });
    await load(user.id, spanish, "t1");
    const all: Scope = { kind: "all" };
    const r = await toolRun(user.id, all, "search_messages", { query: "CUMPLE" });
    expect(r).toContain("2 message(s) match");
    expect(r).toContain("cumpleaños");
    expect(await toolRun(user.id, all, "search_messages", { query: "Alexandra", sender: "me" })).toContain("No messages match");
    const them = await toolRun(user.id, all, "search_messages", { query: "me llamo", sender: "them" });
    expect(them).toContain("Alexandra Ruiz");
    expect(await toolRun(user.id, all, "search_messages", { query: "cumple -noviembre" })).toContain("1 message(s) match");
    expect(await toolRun(user.id, all, "search_messages", { query: "cumpleaños", order: "oldest", limit: 1 })).toContain("mi cumpleaños es en marzo");
    expect(await toolRun(user.id, all, "search_messages", { query: "cumpleanos", fuzzy: true })).toContain("message(s) match"); // accent-less
  });

  it("a one-chat question cannot reach other chats", async () => {
    await resetDb();
    const user = await makeUser("fence", { approved: true });
    await load(user.id, spanish, "t2");
    const convos = await listConversations(user.id);
    const alex = convos.find((c) => c.displayName === "Alex")!.id;
    const sam = convos.find((c) => c.displayName === "Sam")!.id;
    const scope: Scope = { kind: "chat", conversationId: alex };
    expect(await toolRun(user.id, scope, "search_messages", { query: "pineapple" })).toContain("No messages match");
    await expect(toolRun(user.id, scope, "search_messages", { query: "pineapple", conversation: "Sam" })).rejects.toThrow(/No chat matches/);
    const ctx = await buildCtx(user.id, scope, fakeDeps());
    await expect(toolByName.get("search_messages")!.run(ctx, { query: "pineapple", conversation: sam })).rejects.toThrow(/No chat matches|limited to/);
    expect(await toolRun(user.id, scope, "list_conversations", {})).not.toContain("Sam");
    // a message id from another chat cannot be read either
    const samMsg = (await q("select id from messages where conversation_id = $1 limit 1", [sam])).rows[0].id;
    await expect(toolByName.get("read_messages")!.run(ctx, { around_message_id: Number(samMsg) })).rejects.toThrow(/not available/);
  });

  it("a period question only sees that period", async () => {
    await resetDb();
    const user = await makeUser("per", { approved: true });
    const convo = await load(user.id, small, "t3");
    const scope: Scope = { kind: "period", conversationId: convo, from: "2026-02-01", to: "2026-02-05" };
    expect(await toolRun(user.id, scope, "search_messages", { query: "hiking" })).toContain("No messages match");
    expect(await toolRun(user.id, scope, "search_messages", { query: "plant" })).toContain("knocked over the plant");
    expect(await toolRun(user.id, scope, "count_messages", {})).toContain("3 message(s)");
    expect(await toolRun(user.id, scope, "search_messages", { query: "plant", from: "2020-01-01" })).toContain("knocked over the plant"); // clamped, not widened
    const hiking = (await q("select id from messages where body like 'want to go hiking%'")).rows[0].id;
    const ctx = await buildCtx(user.id, scope, fakeDeps());
    await expect(toolByName.get("read_messages")!.run(ctx, { around_message_id: Number(hiking) })).rejects.toThrow(/not available/);
  });

  it("never leaks another user's data", async () => {
    await resetDb();
    const a = await makeUser("iso-a", { approved: true });
    const b = await makeUser("iso-b", { approved: true });
    await load(a.id, small, "t4");
    await load(b.id, spanish, "t5");
    const all: Scope = { kind: "all" };
    expect(await toolRun(a.id, all, "search_messages", { query: "pineapple" })).toContain("No messages match");
    expect(await toolRun(a.id, all, "count_messages", { term: "cumple" })).toContain("0 message(s)");
    expect(await toolRun(a.id, all, "list_conversations", {})).not.toContain("Sam");
    expect(await toolRun(a.id, all, "get_entities", {})).toContain("No extracted entities");
  });

  it("counts, groups and finds first/last", async () => {
    await resetDb();
    const user = await makeUser("count", { approved: true });
    const convo = await load(user.id, small, "t6");
    const r = await toolRun(user.id, { kind: "chat", conversationId: convo }, "count_messages", { term: "the", group_by: "month", sort_by_key: true });
    expect(r).toMatch(/First: #\d+ \[2026-01-02/);
    expect(r).toMatch(/Last: +#\d+ \[2026-02-01/);
    expect(r).toContain("2026-01:");
    expect(await toolRun(user.id, { kind: "chat", conversationId: convo }, "count_messages", { group_by: "sender" })).toMatch(/me: 3[\s\S]*them: 3|them: 3[\s\S]*me: 3/);
  });

  it("reads around a message and pages through a range", async () => {
    await resetDb();
    const user = await makeUser("read", { approved: true });
    const lines: [string, string][] = Array.from({ length: 30 }, (_, i) => [i % 2 ? "alex" : "me_user", `line number ${i}`]);
    const convo = await load(user.id, { friends: { alex: "Alex" }, conversations: { alex: chat(D1, lines) } }, "t7");
    const scope: Scope = { kind: "chat", conversationId: convo };
    const id = Number((await q("select id from messages where body = 'line number 10'")).rows[0].id);
    const around = await toolRun(user.id, scope, "read_messages", { around_message_id: id, before: 2, after: 1 });
    expect(around).toMatch(/line number 8[\s\S]*line number 9[\s\S]*▶ #\d+ [^\n]*line number 10[\s\S]*line number 11/);
    expect(around).not.toContain("line number 7");
    const p1 = await toolRun(user.id, scope, "read_messages", { conversation: "Alex", limit: 10 });
    expect(p1).toContain("line number 0");
    expect(p1).toContain("20 more message(s) after this page");
    const cursor = Number(/after_message_id=(\d+)/.exec(p1)![1]);
    const p2 = await toolRun(user.id, scope, "read_messages", { conversation: "Alex", limit: 10, after_message_id: cursor });
    expect(p2).toContain("line number 10");
    expect(p2).not.toContain("line number 9\n");
    expect(await toolRun(user.id, scope, "read_messages", { newest_first: true, limit: 2, conversation: "Alex" })).toMatch(/line number 28[\s\S]*line number 29/);
  });

  it("finds how a name is written in full, with who wrote it", async () => {
    await resetDb();
    const user = await makeUser("names", { approved: true });
    await load(user.id, {
      friends: { esther: "Esther" },
      conversations: {
        esther: chat(D1, [
          ["me_user", "hola Esther Gómez, how are you"],
          ["esther", "good! esther is just my nickname"],
          ["me_user", "My friend Esther Gómez Ruiz said hi, hola Esther"],
          ["esther", "Hello Esther Gomez here"],
        ]),
      },
    }, "n1");
    const r = await toolRun(user.id, { kind: "all" }, "find_full_names", { name: "esther" });
    expect(r).toContain('"Esther Gómez" — 2×');
    expect(r).toContain('"Esther Gómez Ruiz" — 1×');
    expect(r).toContain('"Esther Gomez" — 1×'); // accents are kept as written; the tally separates spellings
    expect(r).not.toContain('"Hola Esther');
    expect(r).toMatch(/Example: #\d+ \[/);
    expect(await toolRun(user.id, { kind: "all" }, "find_full_names", { name: "esther", sender: "them" })).toContain("by them 1×");
    expect(await toolRun(user.id, { kind: "all" }, "find_full_names", { name: "zzyzx" })).toContain("0 message(s) mention");
  });

  it("overview says who the chat is between and what is (not) known about names", async () => {
    await resetDb();
    const user = await makeUser("ov", { approved: true });
    const convo = await load(user.id, spanish, "t8");
    const r = await toolRun(user.id, { kind: "all" }, "conversation_overview", { conversation: "alex" });
    expect(r).toContain("Snapchat username: alex");
    expect(r).toContain("real full names are only known if someone wrote them");
    expect(r).toContain("sent by me: 1");
    expect(convo).toBeTruthy();
  });

  it("summarises long ranges in parts, anchored to citeable messages", async () => {
    await resetDb();
    const user = await makeUser("sum", { approved: true });
    const lines: [string, string][] = Array.from({ length: 900 }, (_, i) => [i % 2 ? "alex" : "me_user", `message ${i} ${"lorem ipsum dolor sit amet ".repeat(4)}`]);
    const convo = await load(user.id, { friends: { alex: "Alex" }, conversations: { alex: chat(D1, lines) } }, "t9");
    const deps = fakeDeps({ llmReply: () => ({ summary: "They chatted a lot." }) });
    const ctx = await buildCtx(user.id, { kind: "chat", conversationId: convo }, deps);
    const r = await toolByName.get("summarize_period")!.run(ctx, { from: "2026-01", to: "2026-01" });
    expect(deps.calls.llm).toBeGreaterThan(2);
    expect(r.text).toContain("Part 1");
    expect(r.text).toContain("They chatted a lot.");
    const anchor = Number(/Part 1 [^#]*#(\d+)/.exec(r.text)![1]);
    expect(ctx.seen.has(anchor)).toBe(true);
    await expect(toolByName.get("summarize_period")!.run(ctx, { from: "2020-01", to: "2020-02" })).resolves.toMatchObject({ headline: "0 messages" });
  });

  it("uses events and people from a full analysis, with evidence that can be cited", async () => {
    await resetDb();
    const user = await makeUser("ev", { approved: true });
    const convo = await load(user.id, small, "t10");
    await runAnalysis(user.id, convo, "full", fakeDeps());
    const scope: Scope = { kind: "chat", conversationId: convo };
    const ev = await toolRun(user.id, scope, "get_events", { query: "hiking" });
    expect(ev).toContain("Hiking trip planned");
    expect(ev).toMatch(/evidence #\d+ \[/);
    expect(await toolRun(user.id, scope, "get_entities", { query: "mountain" })).toContain("The Mountain (place)");
    const ov = await toolRun(user.id, scope, "conversation_overview", {});
    expect(ov).toContain("Analysis summary");
  });

  it("meaning search returns single messages and says when nothing is indexed", async () => {
    await resetDb();
    const user = await makeUser("mean", { approved: true });
    const convo = await load(user.id, small, "t11");
    const scope: Scope = { kind: "chat", conversationId: convo };
    expect(await toolRun(user.id, scope, "search_meaning", { query: "cat plant" })).toContain("Nothing is indexed");
    await runAnalysis(user.id, convo, "index", fakeDeps());
    const r = await toolRun(user.id, scope, "search_meaning", { query: "cat knocked over the plant" });
    expect(r).toMatch(/#\d+ \[[^\]]+\] [^\n]*my cat knocked over the plant/);
    const noEmb = fakeDeps();
    noEmb.embedder = null;
    expect(await toolRun(user.id, scope, "search_meaning", { query: "cat" }, noEmb)).toContain("unavailable");
  });
});

describe("Ask agent: run_sql sandbox", () => {
  const sqlOf = (userId: string, scope: Scope, query: string) => toolRun(userId, scope, "run_sql", { query });
  const fails = (userId: string, scope: Scope, query: string) => expect(sqlOf(userId, scope, query)).rejects.toThrow();

  it("answers real questions: regex, ordering, grouping, and makes selected messages citeable", async () => {
    await resetDb();
    const user = await makeUser("sqlq", { approved: true });
    await load(user.id, spanish, "q1");
    const all: Scope = { kind: "all" };
    const r = await sqlOf(user.id, all, "select id, sender, body from messages where body_norm like '%cumple%' order by sent_at_ms");
    expect(r).toContain("2 row(s)");
    expect(r).toContain("mi cumpleaños es en marzo");
    const g = await sqlOf(user.id, all, "select chat, sender, count(*) n from messages group by 1, 2 order by 1, 2");
    expect(g).toMatch(/Alex \| me \| 1/);
    expect(await sqlOf(user.id, all, "with x as (select body from messages where body ~ '[A-Z][a-z]+ [A-Z][a-z]+') select count(*) from x")).toContain("1");
    // a hit becomes citeable because id and body were selected
    const ctx = await buildCtx(user.id, all, fakeDeps());
    await toolByName.get("run_sql")!.run(ctx, { query: "select id, body from messages where body_norm like '%llamo%'" });
    const id = Number((await q("select id from messages where body like '%me llamo%'")).rows[0].id);
    expect(ctx.seen.has(id)).toBe(true);
    const ctx2 = await buildCtx(user.id, all, fakeDeps());
    await toolByName.get("run_sql")!.run(ctx2, { query: "select count(*) from messages" });
    expect(ctx2.seen.size).toBe(0);
  });

  it("is limited to the question's chat and period, and to the asking user", async () => {
    await resetDb();
    const a = await makeUser("sql-a", { approved: true });
    const b = await makeUser("sql-b", { approved: true });
    await load(a.id, spanish, "q2");
    await load(b.id, { friends: { zed: "Zed" }, conversations: { zed: chat(D1, [["zed", "secret pineapple recipe"]]) } }, "q3");
    const alex = (await listConversations(a.id)).find((c) => c.displayName === "Alex")!.id;

    expect(await sqlOf(a.id, { kind: "all" }, "select count(*) from messages where body like '%pineapple%'")).toMatch(/\n1\b/); // Sam's pizza line, not user B's recipe
    expect(await sqlOf(a.id, { kind: "all" }, "select count(*) from messages where body like '%secret%'")).toMatch(/\n0\b/);
    expect(await sqlOf(a.id, { kind: "chat", conversationId: alex }, "select count(*) from messages")).toMatch(/\n3\b/);
    expect(await sqlOf(a.id, { kind: "chat", conversationId: alex }, "select count(*) from chats")).toMatch(/\n1\b/);
    const per: Scope = { kind: "period", conversationId: null, from: "2026-02-01", to: "2026-02-28" };
    expect(await sqlOf(a.id, per, "select count(*) from messages")).toMatch(/\n2\b/); // only Sam's chat falls in February
    // and nobody sees the live scope table or other users' tokens
    await fails(a.id, { kind: "all" }, "select * from ask_scopes");
  });

  it("cannot reach real tables, write, run several statements, or widen its own scope", async () => {
    await resetDb();
    const user = await makeUser("sql-evil", { approved: true });
    const other = await makeUser("sql-victim", { approved: true });
    await load(other.id, spanish, "q4");
    const all: Scope = { kind: "all" };
    for (const bad of [
      "select * from public.users",
      "select * from users",
      "select * from user_api_keys",
      "select * from public.messages",
      "select * from pg_shadow",
      "select pg_read_file('/etc/passwd')",
      "delete from messages",
      "insert into messages (body) values ('x')",
      "update messages set body = 'x'",
      "drop table messages",
      "select 1; select 2",
      "select 1) t; drop table users; select * from (select 1",
      "create table x as select 1",
      "select set_config('ask.token', (select token::text from ask_scopes limit 1), true)",
    ]) await fails(user.id, all, bad);
    // switching the token to anything else only makes the views empty
    expect(await sqlOf(user.id, all, "select set_config('ask.token', gen_random_uuid()::text, true), (select count(*) from messages)")).toMatch(/\| 0\b|0 \|/);
    // the victim's data is intact
    expect((await q("select count(*)::int n from messages where user_id = $1", [other.id])).rows[0].n).toBe(5);
    expect((await q("select count(*)::int n from ask_scopes")).rows[0].n).toBe(0); // tokens are always cleaned up
  });

  it("reports SQL mistakes to the model instead of crashing", async () => {
    await resetDb();
    const user = await makeUser("sql-typo", { approved: true });
    await expect(sqlOf(user.id, { kind: "all" }, "select nope from messages")).rejects.toThrow(/SQL error: column "nope"/);
    await expect(sqlOf(user.id, { kind: "all" }, "pragma foo")).rejects.toThrow(/Only a single SELECT/);
  });
});

describe("Ask agent: scopes", () => {
  it("selection: quotes the selected messages with context and stays in the chat", async () => {
    await resetDb();
    const user = await makeUser("sel", { approved: true });
    const convo = await load(user.id, small, "s6");
    const ids = (await q("select id from messages where conversation_id = $1 and body like 'classic%'", [convo])).rows.map((r) => Number(r.id));
    const deps = script([() => ({ text: "They joke about the cat." })]);
    const { threadId } = await ask(user.id, { kind: "selection", conversationId: convo, messageIds: ids }, "explain this", deps);
    const first = deps.calls.chats[0].messages.at(-1)!;
    const text = first.role === "user" ? first.content : "";
    expect(text).toMatch(/▶ #\d+ \[[^\]]+\] Me: classic cat chaos/);
    expect(text).toContain("my cat knocked over the plant again");
    expect(text).toContain("she is a menace");
    expect(deps.calls.chats[0].system).toContain("selected 1 message");
    expect((await getThread(user.id, threadId))!.thread.scope.kind).toBe("selection");
  });

  it("period: answers without calling the model when the period is empty", async () => {
    await resetDb();
    const user = await makeUser("empty", { approved: true });
    const convo = await load(user.id, small, "s8");
    const deps = script([() => ({ text: "should not be used" })]);
    const { threadId } = await ask(user.id, { kind: "period", conversationId: convo, from: "2020-01-01", to: "2020-01-31" }, "anything?", deps);
    expect(deps.calls.chats).toHaveLength(0);
    expect((await getThread(user.id, threadId))!.messages[1].content).toMatch(/no messages/i);
  });

  it("all chats: the roster lists every chat", async () => {
    await resetDb();
    const user = await makeUser("roster", { approved: true });
    await load(user.id, spanish, "s9");
    const deps = script([() => ({ text: "ok" })]);
    await ask(user.id, { kind: "all" }, "who do I talk to?", deps);
    expect(deps.calls.chats[0].system).toContain("Alex (Snapchat username: alex)");
    expect(deps.calls.chats[0].system).toContain("Sam (Snapchat username: sam)");
  });

  it("finalizeCitations numbers citations by first use and merges groups", async () => {
    await resetDb();
    const user = await makeUser("cite", { approved: true });
    const convo = await load(user.id, small, "s10");
    const ctx = await buildCtx(user.id, { kind: "chat", conversationId: convo }, fakeDeps());
    await toolByName.get("search_messages")!.run(ctx, { query: "the", limit: 10 });
    const [a, b] = [...ctx.seen.keys()];
    const r = await finalizeCitations(ctx, `Second [#${b}] then first [#${a}, #${b}] and again [#${b}] .`);
    expect(r.answer).toBe("Second [1] then first [2][1] and again [1].");
    expect(r.sources.map((s) => s.messageId)).toEqual([b, a]);
    const range = await finalizeCitations(ctx, `Both [#${a}–#${b}] and [#${a}-${b}].`);
    expect(range.answer).toBe("Both [1][2] and [1][2].");
  });
});
