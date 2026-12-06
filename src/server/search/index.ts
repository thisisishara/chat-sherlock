import "server-only";
import { getPool } from "../db";
import { getEnv } from "../env";
import type { Embedder, Usage } from "../ai/types";
import { keywordSearch, type Filters, type MessageHit } from "./keyword";
import { meaningSearch } from "./meaning";
import { parseQuery } from "./parse";

export type Mode = "words" | "meaning" | "both";
export type SearchHit = MessageHit & { via: ("words" | "meaning")[] };
export type SearchParams = { q: string; mode: Mode; filters: Filters; page: number; pageSize?: number };
export type SearchResult = {
  hits: SearchHit[];
  /** Number of word matches (null when results are a blend and not paged). */
  total: number | null;
  totalCapped: boolean;
  terms: string[];
  /** Typo-tolerant matches, only offered when exact matches are scarce. */
  similar: SearchHit[];
  notes: string[];
  paged: boolean;
  mode: Mode;
};

const RRF_K = 60;

async function logUsage(userId: string, e: Embedder, usage: Usage) {
  const price = getEnv().EMBED_PRICE_PER_M;
  await getPool().query(
    "insert into usage_log (user_id, provider, model, kind, key_source, input_tokens, output_tokens, cost_usd) values ($1,$2,$3,'search-meaning',$4,$5,0,$6)",
    [userId, e.provider, e.model, e.keySource, usage.inputTokens, price === undefined ? null : (usage.inputTokens * price) / 1_000_000],
  );
}

const tag = (h: MessageHit, via: "words" | "meaning"): SearchHit => ({ ...h, via: [via] });

/**
 * One entry point for the Search page. `embedder` is only needed for meaning/both and is only used then.
 * "both" blends the two ranked lists with reciprocal-rank fusion, so a message found by both rises to the top.
 */
export async function runSearch(userId: string, p: SearchParams, embedder: Embedder | null): Promise<SearchResult> {
  const parsed = parseQuery(p.q);
  const notes: string[] = [];
  let mode = p.mode;
  const base = { terms: parsed.terms, similar: [] as SearchHit[], notes, mode };
  if (!p.q.trim()) return { ...base, hits: [], total: 0, totalCapped: false, paged: false };

  if (mode !== "words" && !embedder) {
    notes.push("Meaning search needs an OpenAI key, so only the words were searched.");
    mode = "words";
    base.mode = mode;
  }

  const pageSize = p.pageSize ?? 25;
  if (mode === "words") {
    const kw = await keywordSearch(userId, { terms: parsed.terms, exclude: parsed.exclude }, p.filters, { limit: pageSize, offset: p.page * pageSize });
    let similar: SearchHit[] = [];
    if (p.page === 0 && kw.total < 3 && parsed.terms.length) {
      const seen = new Set(kw.hits.map((h) => h.id));
      const fz = await keywordSearch(userId, { terms: parsed.terms, exclude: parsed.exclude, fuzzy: true }, p.filters, { limit: 10 });
      similar = fz.hits.filter((h) => !seen.has(h.id)).map((h) => tag(h, "words"));
    }
    return { ...base, hits: kw.hits.map((h) => tag(h, "words")), total: kw.total, totalCapped: kw.totalCapped, similar, paged: true };
  }

  const emb = embedder!;
  const me = await meaningSearch(userId, p.q.replace(/"/g, " "), emb, p.filters, 40);
  await logUsage(userId, emb, me.usage);
  if (me.passages === 0) notes.push("Nothing here is indexed for meaning search yet. Open a chat → Analysis → Index for search.");

  if (mode === "meaning") return { ...base, hits: me.hits.map((h) => tag(h, "meaning")), total: null, totalCapped: false, paged: false };

  const kw = await keywordSearch(userId, { terms: parsed.terms, exclude: parsed.exclude }, p.filters, { limit: 60 });
  const fused = new Map<number, { hit: SearchHit; rrf: number }>();
  kw.hits.forEach((h, i) => fused.set(h.id, { hit: tag(h, "words"), rrf: 1 / (RRF_K + i + 1) }));
  me.hits.forEach((h, i) => {
    const cur = fused.get(h.id);
    if (cur) {
      cur.rrf += 1 / (RRF_K + i + 1);
      cur.hit.via.push("meaning");
    } else fused.set(h.id, { hit: tag(h, "meaning"), rrf: 1 / (RRF_K + i + 1) });
  });
  const hits = [...fused.values()].sort((a, b) => b.rrf - a.rrf).slice(0, 50).map((x) => x.hit);
  return { ...base, hits, total: null, totalCapped: false, paged: false };
}
