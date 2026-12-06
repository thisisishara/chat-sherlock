import "server-only";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { getUserById, isAdmin, touchUser, type User } from "../data/users";

/** The signed-in DB user, or null. Re-read from the DB on every request (cached per request). */
export const getCurrentUser = cache(async (): Promise<User | null> => {
  const session = await auth();
  const id = session?.user?.id;
  if (!id) return null;
  const user = await getUserById(id);
  if (user) await touchUser(user.id);
  return user;
});

/** Signed in (any approval state). */
export async function requireUser(): Promise<User> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return user;
}

/** Signed in AND approved. Everything user-facing goes through this. */
export async function requireApprovedUser(): Promise<User> {
  const user = await requireUser();
  if (user.approvalStatus !== "approved") redirect("/approval-needed");
  return user;
}

export async function requireAdmin(): Promise<User> {
  const user = await requireApprovedUser();
  if (!isAdmin(user)) notFound();
  return user;
}
