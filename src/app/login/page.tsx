import { redirect } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { signIn } from "@/auth";
import { getCurrentUser } from "@/server/auth/session";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
  if (await getCurrentUser()) redirect("/");
  const configured = Boolean(process.env.AUTH_GITHUB_ID && process.env.AUTH_GITHUB_SECRET);

  return (
    <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-6 p-6">
      <div className="flex items-center gap-2">
        <span className="size-6 rounded-md bg-yellow-300" aria-hidden />
        <span className="text-lg font-semibold tracking-tight">chat-sherlock</span>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Sign in</CardTitle>
          <CardDescription>Invite-only. After signing in with GitHub, an admin has to approve your account.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <form
            action={async () => {
              "use server";
              await signIn("github", { redirectTo: "/" });
            }}
          >
            <Button type="submit" className="w-full" disabled={!configured}>
              Continue with GitHub
            </Button>
          </form>
          {!configured && (
            <p className="text-xs text-destructive">
              GitHub OAuth is not configured. Set AUTH_GITHUB_ID and AUTH_GITHUB_SECRET in .env (callback URL:
              http://localhost:3000/api/auth/callback/github), then restart.
            </p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
