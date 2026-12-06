"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAdmin } from "@/server/auth/session";
import { setApprovalStatus, setUseSharedKeys } from "@/server/data/users";

const approvalInput = z.object({
  userId: z.string().uuid(),
  status: z.enum(["pending", "approved", "denied"]),
});

export async function setApprovalAction(formData: FormData) {
  const actor = await requireAdmin();
  const input = approvalInput.parse(Object.fromEntries(formData));
  await setApprovalStatus(actor, input.userId, input.status);
  revalidatePath("/admin/users");
}

const sharedKeysInput = z.object({
  userId: z.string().uuid(),
  value: z.enum(["true", "false"]),
});

export async function setSharedKeysAction(formData: FormData) {
  const actor = await requireAdmin();
  const input = sharedKeysInput.parse(Object.fromEntries(formData));
  await setUseSharedKeys(actor, input.userId, input.value === "true");
  revalidatePath("/admin/users");
}
