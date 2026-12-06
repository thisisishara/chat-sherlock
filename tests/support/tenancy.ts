import { getPool } from "@/server/db";
import { setApprovalStatus, upsertGithubUser, type User } from "@/server/data/users";

let n = 0;

export async function resetDb() {
  await getPool().query("truncate users cascade");
}

export async function makeUser(login = `user${++n}`, opts: { approved?: boolean } = {}): Promise<User> {
  const u = await upsertGithubUser({ githubId: `gh-${login}-${++n}`, login, name: login });
  if (opts.approved) {
    const admin = await ensureAdmin();
    return setApprovalStatus(admin, u.id, "approved");
  }
  return u;
}

export async function ensureAdmin(): Promise<User> {
  return upsertGithubUser({ githubId: "gh-admin-1", login: "thisisishara", name: "Admin" });
}

/** Two approved users for cross-user isolation tests (reuse in every feature that stores user data). */
export async function twoUsers() {
  return { a: await makeUser("alice", { approved: true }), b: await makeUser("bob", { approved: true }) };
}
