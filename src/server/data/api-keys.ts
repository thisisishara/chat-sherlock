import "server-only";
import { getPool } from "../db";
import { decrypt, encrypt } from "../ai/crypto";
import { anthropicLlm, openaiEmbedder, openaiLlm } from "../ai/providers";
import { NoKeyError, PROVIDERS, type AiDeps, type KeySource, type Provider } from "../ai/types";
import { getEnv } from "../env";
import { isAdmin, type User } from "./users";

export async function saveApiKey(userId: string, provider: Provider, plaintext: string) {
  const key = plaintext.trim();
  if (key.length < 20 || /\s/.test(key)) throw new Error("That doesn't look like an API key");
  const e = encrypt(key);
  await getPool().query(
    `insert into user_api_keys (user_id, provider, ciphertext, iv, tag) values ($1, $2, $3, $4, $5)
     on conflict (user_id, provider) do update set ciphertext = excluded.ciphertext, iv = excluded.iv, tag = excluded.tag, created_at = now()`,
    [userId, provider, e.ciphertext, e.iv, e.tag],
  );
}

export async function deleteApiKey(userId: string, provider: Provider) {
  await getPool().query("delete from user_api_keys where user_id = $1 and provider = $2", [userId, provider]);
}

export type KeyStatus = { provider: Provider; hasOwn: boolean; sharedAvailable: boolean; sharedAllowed: boolean };

const sharedKey = (p: Provider) => (p === "openai" ? getEnv().OPENAI_API_KEY : getEnv().ANTHROPIC_API_KEY);
/** The admin may always use shared keys; others only when the admin enabled it for them. */
const sharedAllowed = (u: Pick<User, "role" | "approvalStatus" | "useSharedKeys">) => isAdmin(u) || u.useSharedKeys;

export async function keyStatus(user: User): Promise<KeyStatus[]> {
  const r = await getPool().query<{ provider: Provider }>("select provider from user_api_keys where user_id = $1", [user.id]);
  const own = new Set(r.rows.map((x) => x.provider));
  return PROVIDERS.map((provider) => ({ provider, hasOwn: own.has(provider), sharedAvailable: !!sharedKey(provider), sharedAllowed: sharedAllowed(user) }));
}

/** Own key first; otherwise the server key, only if allowed for this user. */
export async function resolveKey(user: User, provider: Provider): Promise<{ key: string; source: KeySource }> {
  const r = await getPool().query("select ciphertext, iv, tag from user_api_keys where user_id = $1 and provider = $2", [user.id, provider]);
  if (r.rows[0]) return { key: decrypt(r.rows[0]), source: "own" };
  const shared = sharedKey(provider);
  if (!shared) throw new NoKeyError(provider, "none");
  if (!sharedAllowed(user)) throw new NoKeyError(provider, "shared-not-allowed");
  return { key: shared, source: "shared" };
}

export type ChosenModels = { llmProvider: Provider; llmModel: string | null; embedModel: string };
/** `purpose: "ask"` prefers ASK_LLM_PROVIDER / ASK_LLM_MODEL when set. */
export function chosenModels(purpose: "analysis" | "ask" = "analysis"): ChosenModels {
  const e = getEnv();
  const ask = purpose === "ask" && e.ASK_LLM_MODEL;
  return {
    llmProvider: (ask && e.ASK_LLM_PROVIDER) || e.DEFAULT_LLM_PROVIDER,
    llmModel: (ask ? e.ASK_LLM_MODEL : e.DEFAULT_LLM_MODEL) ?? null,
    embedModel: e.DEFAULT_EMBED_MODEL,
  };
}

/** Real providers for this user. Embeddings are OpenAI-only for now; the LLM follows DEFAULT_LLM_PROVIDER. */
export async function buildDeps(user: User, need: { embed: boolean; llm: boolean; purpose?: "analysis" | "ask" }): Promise<AiDeps> {
  const m = chosenModels(need.purpose);
  let embedder = null;
  let llm = null;
  if (need.embed) {
    const k = await resolveKey(user, "openai");
    embedder = openaiEmbedder(k.key, m.embedModel, k.source);
  }
  if (need.llm) {
    if (!m.llmModel) throw new Error("DEFAULT_LLM_MODEL is not set in .env, so there is no model to run the analysis with.");
    const k = await resolveKey(user, m.llmProvider);
    llm = m.llmProvider === "openai" ? openaiLlm(k.key, m.llmModel, k.source) : anthropicLlm(k.key, m.llmModel, k.source);
  }
  return { embedder, llm };
}
