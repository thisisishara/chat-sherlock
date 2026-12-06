import "server-only";
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { getDb } from "../db";
import { users } from "../db/schema";

export type User = typeof users.$inferSelect;
export type ApprovalStatus = User["approvalStatus"];

export class ForbiddenError extends Error {
  constructor(message = "Not allowed") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export const isAdmin = (u: Pick<User, "role" | "approvalStatus">) =>
  u.role === "admin" && u.approvalStatus === "approved";

/** Create the user on first GitHub sign-in, refresh profile fields afterwards. */
export async function upsertGithubUser(p: {
  githubId: string;
  login: string;
  name?: string | null;
  avatarUrl?: string | null;
}): Promise<User> {
  const [row] = await getDb()
    .insert(users)
    .values({ githubId: p.githubId, githubLogin: p.login, name: p.name ?? null, avatarUrl: p.avatarUrl ?? null, lastSeenAt: new Date() })
    .onConflictDoUpdate({
      target: users.githubId,
      set: { githubLogin: p.login, name: p.name ?? null, avatarUrl: p.avatarUrl ?? null, lastSeenAt: sql`now()` },
    })
    .returning();
  return row;
}

export async function getUserById(id: string): Promise<User | null> {
  const [row] = await getDb().select().from(users).where(eq(users.id, id)).limit(1);
  return row ?? null;
}

/** Bump last_seen_at at most once a minute. */
export async function touchUser(id: string): Promise<void> {
  await getDb()
    .update(users)
    .set({ lastSeenAt: sql`now()` })
    .where(and(eq(users.id, id), sql`(${users.lastSeenAt} is null or ${users.lastSeenAt} < now() - interval '1 minute')`));
}

function assertAdmin(actor: User) {
  if (!isAdmin(actor)) throw new ForbiddenError("Admin only");
}

export async function listUsers(actor: User): Promise<User[]> {
  assertAdmin(actor);
  return getDb()
    .select()
    .from(users)
    .orderBy(
      sql`case ${users.approvalStatus} when 'pending' then 0 when 'approved' then 1 else 2 end`,
      asc(users.createdAt),
    );
}

/** Admin rows are immutable here: the DB trigger owns their state. */
export async function setApprovalStatus(actor: User, targetId: string, status: ApprovalStatus): Promise<User> {
  assertAdmin(actor);
  const [row] = await getDb()
    .update(users)
    .set({ approvalStatus: status, ...(status === "approved" ? {} : { useSharedKeys: false }) })
    .where(and(eq(users.id, targetId), ne(users.role, "admin")))
    .returning();
  if (!row) throw new ForbiddenError("User not found or cannot be modified");
  return row;
}

export async function setUseSharedKeys(actor: User, targetId: string, value: boolean): Promise<User> {
  assertAdmin(actor);
  const [row] = await getDb()
    .update(users)
    .set({ useSharedKeys: value })
    // Shared keys can only be switched on for approved users.
    .where(and(eq(users.id, targetId), ne(users.role, "admin"), value ? eq(users.approvalStatus, "approved") : undefined))
    .returning();
  if (!row) throw new ForbiddenError("User not found or cannot be modified");
  return row;
}
