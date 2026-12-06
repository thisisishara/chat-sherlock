export type Provider = "openai" | "anthropic";
export const PROVIDERS: Provider[] = ["openai", "anthropic"];
export type KeySource = "own" | "shared";
export type Usage = { inputTokens: number; outputTokens: number };

export interface Embedder {
  provider: Provider;
  model: string;
  keySource: KeySource;
  embed(texts: string[]): Promise<{ vectors: number[][]; usage: Usage }>;
}

export type ToolDef = { name: string; description: string; parameters: Record<string, unknown> };
export type ToolCall = { id: string; name: string; args: Record<string, unknown> };
export type ChatMsg =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; results: { id: string; name: string; content: string }[] };

export interface Llm {
  provider: Provider;
  model: string;
  keySource: KeySource;
  /** Asks for a single JSON object and returns it parsed. */
  completeJson(system: string, user: string): Promise<{ json: unknown; usage: Usage }>;
  /** One turn of a tool-using conversation: returns the model's text and/or the tool calls it wants made. */
  chat(system: string, messages: ChatMsg[], tools: ToolDef[]): Promise<{ text: string; toolCalls: ToolCall[]; usage: Usage }>;
}

export type AiDeps = { embedder: Embedder | null; llm: Llm | null };

export class NoKeyError extends Error {
  constructor(public provider: Provider, reason: "none" | "shared-not-allowed") {
    super(
      reason === "shared-not-allowed"
        ? `No ${provider} key available: add your own in Settings, or ask the admin to allow the shared key for your account.`
        : `No ${provider} key configured. Add one in Settings or set it in .env.`,
    );
  }
}
