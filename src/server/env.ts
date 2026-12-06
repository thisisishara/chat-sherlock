import "server-only";
import { z } from "zod";

const opt = z.string().optional().transform((v) => v?.trim() || undefined);
const optNum = z.string().optional().transform((v) => (v?.trim() ? Number(v) : undefined));

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  LOCAL_STORAGE_DIR: z.string().default("./.local/storage"),
  LOCAL_INBOX_DIR: z.string().default("./.local/inbox"),
  MAX_UPLOAD_GB: z.coerce.number().positive().default(20),
  EMBED_DIMS: z.coerce.number().int().positive().default(1536),
  PG_IMAGE: z.string().optional(),
  APP_URL: z.string().default("http://localhost:3000"),
  // --- AI providers (shared server keys; users may add their own in Settings) ---
  APP_ENCRYPTION_KEY: opt,
  OPENAI_API_KEY: opt,
  ANTHROPIC_API_KEY: opt,
  DEFAULT_LLM_PROVIDER: z.enum(["openai", "anthropic"]).default("openai"),
  DEFAULT_LLM_MODEL: opt,
  // Ask can use a stronger model than the bulk analysis (falls back to DEFAULT_LLM_*). It makes many small tool-using calls.
  ASK_LLM_PROVIDER: z.enum(["openai", "anthropic"]).optional(),
  ASK_LLM_MODEL: opt,
  ASK_REVIEW: z.enum(["true", "false"]).default("true").transform((v) => v === "true"),
  ASK_MAX_STEPS: z.coerce.number().int().min(3).max(30).default(14),
  DEFAULT_EMBED_MODEL: z.string().default("text-embedding-3-small"),
  // Optional prices (USD per 1M tokens) so usage_log can record a cost. Unset = cost not recorded.
  LLM_PRICE_IN_PER_M: optNum,
  LLM_PRICE_OUT_PER_M: optNum,
  EMBED_PRICE_PER_M: optNum,
  // --- analysis tuning ---
  SEMANTIC_GAP_SECONDS: z.coerce.number().int().positive().default(1800),
  CONVERSATION_MEMORY_TURNS: z.coerce.number().int().min(0).max(20).default(6),
  WINDOW_MAX_CHARS: z.coerce.number().int().min(200).default(1500),
});

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Parsed lazily so `next build` does not need runtime secrets. */
export function getEnv(): Env {
  cached ??= schema.parse(process.env);
  return cached;
}
