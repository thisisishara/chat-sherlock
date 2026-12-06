"use server";

import { redirect } from "next/navigation";
import { requireApprovedUser } from "@/server/auth/session";
import { deleteConversation } from "@/server/data/conversations";
import { getConversation, listMessages, type ChatMessage } from "@/server/data/messages";

const UUID = /^[0-9a-f-]{36}$/;
const CHUNK = 80;

/** Next chunk of messages before/after a cursor, oldest → newest. */
export async function loadMore(conversationId: string, dir: "older" | "newer", ms: number, id: number): Promise<{ messages: ChatMessage[]; hasMore: boolean }> {
  const user = await requireApprovedUser();
  if (!UUID.test(conversationId) || !Number.isSafeInteger(ms) || !Number.isSafeInteger(id)) throw new Error("Bad request");
  const page = await listMessages(user.id, conversationId, dir === "older" ? { before: { ms, id }, limit: CHUNK } : { after: { ms, id }, limit: CHUNK });
  return { messages: page.messages, hasMore: dir === "older" ? page.hasOlder : page.hasNewer };
}

/** Permanent. The typed name is re-checked here so the confirmation cannot be skipped by calling the action directly. */
export async function deleteChatAction(conversationId: string, typedName: string): Promise<{ error: string }> {
  const user = await requireApprovedUser();
  if (!UUID.test(conversationId)) return { error: "Bad request" };
  const convo = await getConversation(user.id, conversationId);
  if (!convo) return { error: "Chat not found" };
  if (typedName.trim().toLowerCase() !== convo.displayName.trim().toLowerCase()) return { error: "The name you typed does not match." };
  const r = await deleteConversation(user.id, conversationId);
  if (!r.ok) return { error: r.error };
  redirect("/");
}
