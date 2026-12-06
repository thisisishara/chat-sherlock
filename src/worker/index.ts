/** Background worker: polls the jobs table. Run with NODE_OPTIONS=--conditions=react-server (see Dockerfile). */
import { handleAnalysis } from "../server/analysis/job";
import { handleCommit, handleScan } from "../server/importer/jobs";
import { claimNext, finishJob, requeueStaleJobs, type Job } from "../server/jobs/queue";
import { getPool } from "../server/db";

const handlers: Record<string, (job: Job) => Promise<void>> = {
  "import.scan": handleScan,
  "import.commit": handleCommit,
  "analysis.run": handleAnalysis,
};

let stopping = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => (stopping = true));

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const stale = await requeueStaleJobs();
console.log(`[worker] started${stale ? `, re-queued ${stale} interrupted job(s)` : ""}`);

while (!stopping) {
  const job = await claimNext();
  if (!job) {
    await sleep(1000);
    continue;
  }
  console.log(`[worker] job ${job.id} ${job.kind}`);
  const started = Date.now();
  try {
    const handler = handlers[job.kind];
    if (!handler) throw new Error(`unknown job kind ${job.kind}`);
    await handler(job);
    await finishJob(job.id, null);
    console.log(`[worker] job ${job.id} done in ${((Date.now() - started) / 1000).toFixed(1)}s`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await finishJob(job.id, msg);
    console.error(`[worker] job ${job.id} failed: ${msg}`);
  }
}
await getPool().end();
console.log("[worker] stopped");
