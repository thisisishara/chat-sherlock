import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { signOut } from "@/auth";
import { requireUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function ApprovalNeededPage() {
  const user = await requireUser();
  if (user.approvalStatus === "approved") redirect("/");
  const denied = user.approvalStatus === "denied";

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 p-6">
      <Card>
        <CardHeader>
          <CardTitle>{denied ? "Access denied" : "Approval needed"}</CardTitle>
          <CardDescription>
            Signed in as <span className="font-mono">@{user.githubLogin}</span>.{" "}
            {denied
              ? "The admin has declined this account."
              : "The admin has been notified of your request. Come back once you have been approved."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            action={async () => {
              "use server";
              await signOut({ redirectTo: "/login" });
            }}
          >
            <Button type="submit" variant="outline" className="w-full">
              Sign out
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
