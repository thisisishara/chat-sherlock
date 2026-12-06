import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getUserById } from "@/server/data/users";
import { stopRun } from "@/server/ask/runs";

export const dynamic = "force-dynamic";

/** `POST /api/ask/stop {threadId}`: stops the thread's running answer (the question stays in the thread). */
export async function POST(request: Request) {
  const session = await auth();
  const user = session?.user?.id ? await getUserById(session.user.id) : null;
  if (!user || user.approvalStatus !== "approved") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { threadId?: string } | null;
  if (!body?.threadId || !/^[0-9a-f-]{36}$/.test(body.threadId)) return NextResponse.json({ error: "That request isn't valid." }, { status: 400 });
  return NextResponse.json({ stopped: await stopRun(user.id, body.threadId) });
}
