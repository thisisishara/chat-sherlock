import { signOut } from "@/auth";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { QuickSearch } from "@/components/quick-search";
import { SidebarNav } from "@/components/sidebar-nav";
import { requireApprovedUser } from "@/server/auth/session";
import { isAdmin } from "@/server/data/users";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requireApprovedUser();
  return (
    <div className="flex h-screen overflow-hidden">
      <aside className="flex w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r bg-card p-4">
        <div className="flex items-center gap-2 px-1 pb-2">
          <span className="size-5 rounded-md bg-yellow-300" aria-hidden />
          <span className="font-semibold tracking-tight">chat-sherlock</span>
        </div>
        <QuickSearch />
        <SidebarNav admin={isAdmin(user)} />
        <div className="mt-auto flex items-center gap-2">
          <Avatar className="size-7">
            {user.avatarUrl && <AvatarImage src={user.avatarUrl} alt="" />}
            <AvatarFallback>{user.githubLogin[0]?.toUpperCase()}</AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-xs font-medium">{user.githubLogin}</div>
            <div className="text-[11px] text-muted-foreground">{user.role === "admin" ? "Admin" : "User"}</div>
          </div>
          <form
            action={async () => {
              "use server";
              await signOut({ redirectTo: "/login" });
            }}
          >
            <Button type="submit" variant="ghost" size="sm">
              Sign out
            </Button>
          </form>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto bg-muted/30 p-8">{children}</main>
    </div>
  );
}
