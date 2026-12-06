import "server-only";
import { getEnv } from "../env";
import { parseJsonLoose, postJson } from "./http";
import type { Embedder, KeySource, Llm, ToolCall } from "./types";

const parseArgs = (raw: unknown): Record<string, unknown> => {
  if (raw && typeof raw === "object") return raw as Record<string, unknown>;
  try {
    const v = JSON.parse(String(raw || "{}"));
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
};

export function openaiEmbedder(apiKey: string, model: string, keySource: KeySource): Embedder {
  return {
    provider: "openai",
    model,
    keySource,
    async embed(texts) {
      const body: Record<string, unknown> = { model, input: texts };
      if (model.startsWith("text-embedding-3")) body.dimensions = getEnv().EMBED_DIMS;
      const j = (await postJson("https://api.openai.com/v1/embeddings", { authorization: `Bearer ${apiKey}` }, body, "OpenAI embeddings")) as {
        data: { index: number; embedding: number[] }[];
        usage?: { prompt_tokens?: number };
      };
      const vectors = [...j.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
      if (vectors.length !== texts.length) throw new Error("OpenAI returned a different number of embeddings than requested");
      return { vectors, usage: { inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: 0 } };
    },
  };
}

export function openaiLlm(apiKey: string, model: string, keySource: KeySource): Llm {
  return {
    provider: "openai",
    model,
    keySource,
    async completeJson(system, user) {
      const j = (await postJson(
        "https://api.openai.com/v1/chat/completions",
        { authorization: `Bearer ${apiKey}` },
        { model, response_format: { type: "json_object" }, messages: [{ role: "system", content: system }, { role: "user", content: user }] },
        "OpenAI chat",
      )) as { choices: { message: { content: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      const text = j.choices[0]?.message?.content;
      if (!text) throw new Error("OpenAI returned an empty reply");
      return { json: parseJsonLoose(text), usage: { inputTokens: j.usage?.prompt_tokens ?? 0, outputTokens: j.usage?.completion_tokens ?? 0 } };
    },
    // Responses API: unlike chat completions, it allows function tools together with reasoning models.
    async chat(system, messages, tools) {
      const input: unknown[] = [];
      for (const m of messages) {
        if (m.role === "user") input.push({ role: "user", content: m.content });
        else if (m.role === "assistant") {
          if (m.content) input.push({ role: "assistant", content: m.content });
          for (const c of m.toolCalls ?? []) input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: JSON.stringify(c.args) });
        } else for (const r of m.results) input.push({ type: "function_call_output", call_id: r.id, output: r.content });
      }
      const j = (await postJson(
        "https://api.openai.com/v1/responses",
        { authorization: `Bearer ${apiKey}` },
        { model, instructions: system, input, store: false, ...(tools.length ? { tools: tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters })) } : {}) },
        "OpenAI responses",
      )) as {
        output: { type: string; call_id?: string; name?: string; arguments?: string; content?: { type: string; text?: string }[] }[];
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      const text = j.output.filter((o) => o.type === "message").flatMap((o) => o.content ?? []).filter((c) => c.type === "output_text").map((c) => c.text ?? "").join("");
      const toolCalls: ToolCall[] = j.output.filter((o) => o.type === "function_call").map((o) => ({ id: String(o.call_id), name: String(o.name), args: parseArgs(o.arguments) }));
      return { text, toolCalls, usage: { inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0 } };
    },
  };
}

export function anthropicLlm(apiKey: string, model: string, keySource: KeySource): Llm {
  return {
    provider: "anthropic",
    model,
    keySource,
    async completeJson(system, user) {
      const j = (await postJson(
        "https://api.anthropic.com/v1/messages",
        { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        { model, max_tokens: 8192, system: `${system}\nRespond with a single JSON object and nothing else.`, messages: [{ role: "user", content: user }] },
        "Anthropic messages",
      )) as { content: { type: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } };
      const text = j.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
      if (!text) throw new Error("Anthropic returned an empty reply");
      return { json: parseJsonLoose(text), usage: { inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0 } };
    },
    async chat(system, messages, tools) {
      const msgs: unknown[] = [];
      for (const m of messages) {
        if (m.role === "user") msgs.push({ role: "user", content: m.content });
        else if (m.role === "assistant")
          msgs.push({
            role: "assistant",
            content: [...(m.content ? [{ type: "text", text: m.content }] : []), ...(m.toolCalls ?? []).map((c) => ({ type: "tool_use", id: c.id, name: c.name, input: c.args }))],
          });
        else msgs.push({ role: "user", content: m.results.map((r) => ({ type: "tool_result", tool_use_id: r.id, content: r.content })) });
      }
      const j = (await postJson(
        "https://api.anthropic.com/v1/messages",
        { "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        { model, max_tokens: 8192, system, messages: msgs, ...(tools.length ? { tools: tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters })) } : {}) },
        "Anthropic messages",
      )) as { content: { type: string; text?: string; id?: string; name?: string; input?: unknown }[]; usage?: { input_tokens?: number; output_tokens?: number } };
      const text = j.content.filter((c) => c.type === "text").map((c) => c.text ?? "").join("");
      const toolCalls: ToolCall[] = j.content.filter((c) => c.type === "tool_use").map((c) => ({ id: String(c.id), name: String(c.name), args: parseArgs(c.input) }));
      return { text, toolCalls, usage: { inputTokens: j.usage?.input_tokens ?? 0, outputTokens: j.usage?.output_tokens ?? 0 } };
    },
  };
}
