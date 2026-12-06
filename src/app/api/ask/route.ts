import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { buildDeps } from "@/server/data/api-keys";
import { getUserById } from "@/server/data/users";
import { BusyError, getRunView, runningThreads, startRun } from "@/server/ask/runs";

export const dynamic = "force-dynamic";

async function approvedUser() {
  const session = await auth();
  const user = session?.user?.id ? await getUserById(session.user.id) : null;
  return user && user.approvalStatus === "approved" ? user : null;
}

const UUID = /^[0-9a-f-]{36}$/;

/**
 * `POST /api/ask {threadId?, scope, question}`: stores the question and starts researching in the background; returns
 * `{threadId, runId}` at once. Progress is read with GET, so switching pages or threads never interrupts a run.
 */
export async function POST(request: Request) {
  const user = await approvedUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => null)) as { threadId?: string; scope?: unknown; question?: string; retry?: boolean } | null;
  if (body?.retry && body.threadId && body.question === undefined) body.question = "";
  if (!body || typeof body.question !== "string" || (body.threadId !== undefined && !UUID.test(String(body.threadId)))) return NextResponse.json({ error: "That request isn't valid." }, { status: 400 });
  try {
    const deps = await buildDeps(user, { embed: false, llm: true, purpose: "ask" });
    // Meaning search is a bonus: without an OpenAI key the agent still has exact-word search, SQL and reading.
    try {
      deps.embedder = (await buildDeps(user, { embed: true, llm: false })).embedder;
    } catch {}
    const r = await startRun(user.id, { threadId: body.threadId, scope: body.scope, question: body.question, retry: body.retry === true }, deps);
    return NextResponse.json({ threadId: r.threadId, runId: r.runId });
  } catch (e) {
    if (e instanceof BusyError) return NextResponse.json({ error: e.message }, { status: 409 });
    return NextResponse.json({ error: e instanceof Error ? e.message.slice(0, 400) : "Something went wrong" }, { status: 400 });
  }
}

/** `GET /api/ask?thread=<id>`: the latest run of a thread (progress events, status) and its answer once done. `GET /api/ask?running=1`: the threads researching now. */
export async function GET(request: Request) {
  const user = await approvedUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const sp = new URL(request.url).searchParams;
  if (sp.get("running")) return NextResponse.json({ threads: await runningThreads(user.id) }, { headers: { "cache-control": "no-store" } });
  const thread = sp.get("thread") ?? "";
  if (!UUID.test(thread)) return NextResponse.json({ error: "That request isn't valid." }, { status: 400 });
  return NextResponse.json(await getRunView(user.id, thread), { headers: { "cache-control": "no-store" } });
}
