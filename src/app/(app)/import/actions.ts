"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireApprovedUser } from "@/server/auth/session";
import { discardImport, importFromInbox, queueCommit, queueScan } from "@/server/data/imports";

export async function importInboxFile(formData: FormData) {
  const user = await requireApprovedUser();
  const imp = await importFromInbox(user.id, String(formData.get("name") ?? ""));
  redirect(`/import/${imp.id}`);
}

export async function startImport(importId: string, keys: string[]) {
  const user = await requireApprovedUser();
  await queueCommit(user.id, importId, keys);
  revalidatePath(`/import/${importId}`);
}

export async function rescan(importId: string) {
  const user = await requireApprovedUser();
  await queueScan(user.id, importId);
  revalidatePath(`/import/${importId}`);
}

export async function discard(importId: string) {
  const user = await requireApprovedUser();
  await discardImport(user.id, importId);
  redirect("/import");
}
