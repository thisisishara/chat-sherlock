import "server-only";
import { buildDeps } from "../data/api-keys";
import { getUserById } from "../data/users";
import type { Job } from "../jobs/queue";
import { getPool } from "../db";
import { runAnalysis, type Depth } from "./pipeline";

export async function handleAnalysis(job: Job) {
  const conversationId = String(job.payload.conversationId);
  const depth: Depth = job.payload.depth === "full" ? "full" : "index";
  const user = await getUserById(job.userId);
  if (!user || user.approvalStatus !== "approved") throw new Error("User is not approved");
  try {
    const deps = await buildDeps(user, { embed: true, llm: depth === "full" });
    await runAnalysis(user.id, conversationId, depth, deps);
  } catch (e) {
    // runAnalysis records its own failures; this covers errors before it starts (missing key, no model).
    await getPool().query(
      `insert into analysis_state (conversation_id, user_id, status, error) values ($1, $2, 'failed', $3)
       on conflict (conversation_id) do update set status = 'failed', error = $3, progress = null, updated_at = now()`,
      [conversationId, user.id, e instanceof Error ? e.message.slice(0, 500) : "Analysis failed"],
    );
    throw e;
  }
}
