"use server";

import { requireApprovedUser } from "@/server/auth/session";
import { listConversationMedia, type GalleryItem, type MediaKind } from "@/server/data/messages";

const UUID = /^[0-9a-f-]{36}$/;

export async function loadMoreMedia(conversationId: string, kind: MediaKind, cursor: string): Promise<{ items: GalleryItem[]; hasMore: boolean }> {
  const user = await requireApprovedUser();
  if (!UUID.test(conversationId) || !["all", "image", "video", "audio"].includes(kind)) throw new Error("Bad request");
  return listConversationMedia(user.id, conversationId, { kind, cursor });
}
