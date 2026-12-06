import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/page-header";
import { timeAgo } from "@/lib/format";
import { requireAdmin } from "@/server/auth/session";
import { listUsers, type User } from "@/server/data/users";
import { setApprovalAction, setSharedKeysAction } from "./actions";

export const dynamic = "force-dynamic";

function ApprovalButton({ user, status, label, primary }: { user: User; status: "approved" | "denied" | "pending"; label: string; primary?: boolean }) {
  return (
    <form action={setApprovalAction}>
      <input type="hidden" name="userId" value={user.id} />
      <input type="hidden" name="status" value={status} />
      <Button type="submit" size="sm" variant={primary ? "default" : "outline"}>
        {label}
      </Button>
    </form>
  );
}

function SharedKeysToggle({ user }: { user: User }) {
  const locked = user.role === "admin";
  const on = user.useSharedKeys;
  const note = locked ? "always on (admin)" : on ? "allowed" : "own key only";
  return (
    <form action={setSharedKeysAction} className="flex items-center gap-2">
      <input type="hidden" name="userId" value={user.id} />
      <input type="hidden" name="value" value={String(!on)} />
      <button
        type="submit"
        role="switch"
        aria-checked={on}
        aria-label={`Use shared API keys for ${user.githubLogin}`}
        disabled={locked || user.approvalStatus !== "approved"}
        className="relative h-5 w-9 shrink-0 rounded-full bg-zinc-300 transition-colors aria-checked:bg-zinc-900 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className={`absolute top-0.5 size-4 rounded-full bg-white transition-all ${on ? "left-[18px]" : "left-0.5"}`} />
      </button>
      <span className="text-xs text-muted-foreground">{note}</span>
    </form>
  );
}

const statusVariant = { approved: "secondary", pending: "outline", denied: "destructive" } as const;

export default async function AdminUsersPage() {
  const actor = await requireAdmin();
  const users = await listUsers(actor);
  const pending = users.filter((u) => u.approvalStatus === "pending");
  const approved = users.filter((u) => u.approvalStatus === "approved").length;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Users"
        subtitle={`${pending.length} pending approval · ${approved} approved · invite-only (GitHub sign-in, admin approves)`}
      />

      {pending.length > 0 && (
        <div className="rounded-xl bg-amber-100 px-4 py-3 text-sm font-medium text-amber-900">
          {pending.map((u) => `@${u.githubLogin}`).join(", ")} {pending.length === 1 ? "is" : "are"} waiting for approval.
        </div>
      )}

      <div className="rounded-xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>GitHub user</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Use shared API keys</TableHead>
              <TableHead>Last seen</TableHead>
              <TableHead>Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.map((u) => (
              <TableRow key={u.id} className={u.approvalStatus === "pending" ? "bg-yellow-50" : undefined}>
                <TableCell>
                  <div className="flex items-center gap-2.5">
                    <Avatar className="size-7">
                      {u.avatarUrl && <AvatarImage src={u.avatarUrl} alt="" />}
                      <AvatarFallback>{u.githubLogin[0]?.toUpperCase()}</AvatarFallback>
                    </Avatar>
                    <div className="leading-tight">
                      <div className="text-sm font-medium">@{u.githubLogin}</div>
                      <div className="text-xs text-muted-foreground">{u.name ?? "—"}</div>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant={statusVariant[u.approvalStatus]} className="capitalize">
                    {u.approvalStatus}
                  </Badge>
                </TableCell>
                <TableCell className="text-muted-foreground capitalize">{u.role}</TableCell>
                <TableCell>
                  <SharedKeysToggle user={u} />
                </TableCell>
                <TableCell className="text-muted-foreground">{u.id === actor.id ? "now" : timeAgo(u.lastSeenAt)}</TableCell>
                <TableCell>
                  <div className="flex gap-1.5">
                    {u.role === "admin" ? (
                      <span className="text-muted-foreground">—</span>
                    ) : u.approvalStatus === "pending" ? (
                      <>
                        <ApprovalButton user={u} status="approved" label="Approve" primary />
                        <ApprovalButton user={u} status="denied" label="Deny" />
                      </>
                    ) : u.approvalStatus === "approved" ? (
                      <ApprovalButton user={u} status="denied" label="Revoke" />
                    ) : (
                      <ApprovalButton user={u} status="approved" label="Re-approve" />
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <div className="space-y-1.5 rounded-xl border bg-card p-4 text-xs text-muted-foreground">
        <div className="text-sm font-semibold text-foreground">How access works</div>
        <p>• thisisishara is always admin + approved (enforced by a database trigger). Nobody else can be admin.</p>
        <p>• New GitHub users are created as Pending on first sign-in and see &quot;Approval needed&quot;.</p>
        <p>• &quot;Use shared API keys&quot; lets a user run LLM/embedding calls on the server keys in .env. Off = they must add their own key in Settings.</p>
      </div>
    </div>
  );
}
