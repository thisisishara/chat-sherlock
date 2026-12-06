import { beforeEach, describe, expect, it } from "vitest";
import {
  ForbiddenError,
  isAdmin,
  listUsers,
  setApprovalStatus,
  setUseSharedKeys,
  upsertGithubUser,
} from "@/server/data/users";
import { ensureAdmin, makeUser, resetDb, twoUsers } from "../support/tenancy";

beforeEach(resetDb);

describe("sign-in upsert", () => {
  it("creates pending users and is idempotent per GitHub id", async () => {
    const first = await upsertGithubUser({ githubId: "42", login: "dana", name: "Dana" });
    expect(first.approvalStatus).toBe("pending");
    const again = await upsertGithubUser({ githubId: "42", login: "dana", name: "Dana K." });
    expect(again.id).toBe(first.id);
    expect(again.name).toBe("Dana K.");
    expect(again.approvalStatus).toBe("pending");
  });

  it("does not let a sign-in change approval state", async () => {
    const admin = await ensureAdmin();
    const u = await upsertGithubUser({ githubId: "7", login: "erin" });
    await setApprovalStatus(admin, u.id, "approved");
    const again = await upsertGithubUser({ githubId: "7", login: "erin" });
    expect(again.approvalStatus).toBe("approved");
  });

  it("the admin is admin from the very first sign-in", async () => {
    const admin = await ensureAdmin();
    expect(isAdmin(admin)).toBe(true);
  });
});

describe("admin operations", () => {
  it("admin can approve, deny and re-approve", async () => {
    const admin = await ensureAdmin();
    const u = await makeUser("frank");
    expect((await setApprovalStatus(admin, u.id, "approved")).approvalStatus).toBe("approved");
    const denied = await setApprovalStatus(admin, u.id, "denied");
    expect(denied.approvalStatus).toBe("denied");
    expect((await setApprovalStatus(admin, u.id, "approved")).approvalStatus).toBe("approved");
  });

  it("denying a user also switches off shared keys", async () => {
    const admin = await ensureAdmin();
    const u = await makeUser("gina", { approved: true });
    await setUseSharedKeys(admin, u.id, true);
    const denied = await setApprovalStatus(admin, u.id, "denied");
    expect(denied.useSharedKeys).toBe(false);
  });

  it("toggles shared keys per user", async () => {
    const admin = await ensureAdmin();
    const u = await makeUser("hank", { approved: true });
    expect(u.useSharedKeys).toBe(false);
    expect((await setUseSharedKeys(admin, u.id, true)).useSharedKeys).toBe(true);
    expect((await setUseSharedKeys(admin, u.id, false)).useSharedKeys).toBe(false);
  });

  it("cannot enable shared keys for a pending or denied user, but can switch them off", async () => {
    const admin = await ensureAdmin();
    const pending = await makeUser("lena");
    await expect(setUseSharedKeys(admin, pending.id, true)).rejects.toBeInstanceOf(ForbiddenError);
    const ok = await makeUser("milo", { approved: true });
    await setUseSharedKeys(admin, ok.id, true);
    await setApprovalStatus(admin, ok.id, "denied");
    await expect(setUseSharedKeys(admin, ok.id, true)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await setUseSharedKeys(admin, ok.id, false)).useSharedKeys).toBe(false);
  });

  it("non-admins (even approved) cannot manage users", async () => {
    const { a, b } = await twoUsers();
    await expect(setApprovalStatus(a, b.id, "denied")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setUseSharedKeys(a, b.id, true)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listUsers(a)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("a pending or denied account cannot act as admin even with a stale object", async () => {
    const admin = await ensureAdmin();
    const stale = { ...admin, approvalStatus: "denied" as const };
    const u = await makeUser("ivy");
    await expect(setApprovalStatus(stale, u.id, "approved")).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("the admin row cannot be changed through these functions", async () => {
    const admin = await ensureAdmin();
    await expect(setApprovalStatus(admin, admin.id, "denied")).rejects.toBeInstanceOf(ForbiddenError);
    await expect(setUseSharedKeys(admin, admin.id, false)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("lists pending users first", async () => {
    const admin = await ensureAdmin();
    await makeUser("jo", { approved: true });
    await makeUser("kai");
    const list = await listUsers(admin);
    expect(list[0].approvalStatus).toBe("pending");
  });
});
