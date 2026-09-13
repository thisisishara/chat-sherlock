export const LLM_PROVIDERS = ["openai", "anthropic", "gemini", "openrouter"] as const;
export const EMBEDDING_PROVIDERS = ["openai", "gemini", "openrouter"] as const;

export function providersFor(type: "llm" | "embedding"): readonly string[] {
  return type === "embedding" ? EMBEDDING_PROVIDERS : LLM_PROVIDERS;
}
