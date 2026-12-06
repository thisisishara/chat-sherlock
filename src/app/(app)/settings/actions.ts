"use server";

import { revalidatePath } from "next/cache";
import { requireApprovedUser } from "@/server/auth/session";
import { deleteApiKey, saveApiKey } from "@/server/data/api-keys";
import { PROVIDERS, type Provider } from "@/server/ai/types";

const provider = (v: FormDataEntryValue | null): Provider => {
  if (!PROVIDERS.includes(v as Provider)) throw new Error("Unknown provider");
  return v as Provider;
};

export async function saveKey(_prev: { error?: string; ok?: boolean }, formData: FormData): Promise<{ error?: string; ok?: boolean }> {
  const user = await requireApprovedUser();
  try {
    await saveApiKey(user.id, provider(formData.get("provider")), String(formData.get("key") ?? ""));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Could not save the key" };
  }
  revalidatePath("/settings");
  return { ok: true };
}

export async function removeKey(formData: FormData) {
  const user = await requireApprovedUser();
  await deleteApiKey(user.id, provider(formData.get("provider")));
  revalidatePath("/settings");
}
