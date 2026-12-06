"use server";

import { requireApprovedUser } from "@/server/auth/session";
import { runSearch } from "@/server/search";

const UUID = /^[0-9a-f-]{36}$/;

export type QuickHit = { id: number; conversationId: string; conversationName: string; sentAtMs: number; senderIsMe: boolean; body: string };
export type QuickResult = { hits: QuickHit[]; total: number | null; capped: boolean };

/** Word search only: it is fast, free and sends nothing to a provider. Meaning search stays on the full Search page. */
export async function quickSearch(q: string, chatId?: string): Promise<QuickResult> {
  const user = await requireApprovedUser();
  const query = q.slice(0, 300);
  if (!query.trim()) return { hits: [], total: 0, capped: false };
  const r = await runSearch(
    user.id,
    { q: query, mode: "words", page: 0, pageSize: 8, filters: { conversationId: chatId && UUID.test(chatId) ? chatId : undefined } },
    null,
  );
  const hits = [...r.hits, ...r.similar].slice(0, 8).map((h) => ({
    id: h.id,
    conversationId: h.conversationId,
    conversationName: h.conversationName,
    sentAtMs: h.sentAtMs,
    senderIsMe: h.senderIsMe,
    body: h.body.slice(0, 240),
  }));
  return { hits, total: r.total, capped: r.totalCapped };
}
