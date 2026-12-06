import { createHash } from "node:crypto";
import type { AiDeps, ChatMsg, Embedder, Llm, ToolDef } from "@/server/ai/types";

export type ChatTurn = { system: string; messages: ChatMsg[]; tools: ToolDef[]; step: number };
export type ChatReply = { text?: string; calls?: { name: string; args: Record<string, unknown> }[] };

/** Hashed bag-of-words → 1536-dim unit vector. Texts sharing words end up close together. */
export function fakeVector(text: string): number[] {
  const v = new Array<number>(1536).fill(0);
  for (const w of text.toLowerCase().match(/[a-z]{3,}/g) ?? []) v[createHash("md5").update(w).digest().readUInt16BE(0) % 1536] += 1;
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / n);
}

export function fakeDeps(opts: { llmReply?: (user: string) => unknown; chat?: (t: ChatTurn) => ChatReply } = {}): AiDeps & { calls: { embed: number; llm: number; llmInputs: string[]; chats: ChatTurn[] } } {
  const calls = { embed: 0, llm: 0, llmInputs: [] as string[], chats: [] as ChatTurn[] };
  const embedder: Embedder = {
    provider: "openai",
    model: "fake-embed",
    keySource: "shared",
    async embed(texts) {
      calls.embed++;
      return { vectors: texts.map(fakeVector), usage: { inputTokens: Math.ceil(texts.join("").length / 4), outputTokens: 0 } };
    },
  };
  const llm: Llm = {
    provider: "openai",
    model: "fake-llm",
    keySource: "shared",
    async completeJson(_system, user) {
      calls.llm++;
      calls.llmInputs.push(user);
      const json = opts.llmReply
        ? opts.llmReply(user)
        : user.startsWith("{")
          ? { summary: "A friendly chat about hiking.", relationship: "friends", people: [], recurring_topics: ["hiking"], timeline: [] }
          : { events: [{ title: "Hiking trip planned", summary: "They planned a hike up the mountain.", date: "2026-01-02", windows: [1] }], entities: [{ kind: "place", name: "The Mountain", attributes: { note: "hike" }, windows: [1] }] };
      return { json, usage: { inputTokens: 100, outputTokens: 20 } };
    },
    async chat(system, messages, tools) {
      const turn = { system, messages: structuredClone(messages), tools, step: calls.chats.length };
      calls.chats.push(turn);
      const r = opts.chat ? opts.chat(turn) : { text: "OK" };
      return { text: r.text ?? "", toolCalls: (r.calls ?? []).map((c, i) => ({ id: `call_${turn.step}_${i}`, name: c.name, args: c.args })), usage: { inputTokens: 100, outputTokens: 20 } };
    },
  };
  return { embedder, llm, calls };
}
