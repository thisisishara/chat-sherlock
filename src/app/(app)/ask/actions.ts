"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireApprovedUser } from "@/server/auth/session";
import { deleteThread } from "@/server/data/ask";

export async function deleteThreadAction(formData: FormData) {
  const user = await requireApprovedUser();
  await deleteThread(user.id, String(formData.get("id") ?? ""));
  revalidatePath("/ask");
  redirect("/ask");
}
