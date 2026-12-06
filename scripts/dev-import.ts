/**
 * Dev CLI: run a full scan + import of a backup zip against DATABASE_URL (use a scratch DB!).
 *   NODE_OPTIONS=--conditions=react-server tsx scripts/dev-import.ts /path/to/backup.zip
 * Prints aggregate numbers only — never names or message contents.
 */
import path from "node:path";
import { getPool } from "../src/server/db";
import { upsertGithubUser } from "../src/server/data/users";
import { getImport, importFromInbox, queueCommit } from "../src/server/data/imports";
import { handleCommit, handleScan } from "../src/server/importer/jobs";
import { claimNext, finishJob } from "../src/server/jobs/queue";

const zip = process.argv[2];
if (!zip) throw new Error("usage: dev-import.ts <backup.zip>");
process.env.LOCAL_INBOX_DIR = path.dirname(path.resolve(zip));

async function runNext(handler: typeof handleScan) {
  const job = await claimNext();
  if (!job) throw new Error("no job queued");
  const t = Date.now();
  try {
    await handler(job);
    await finishJob(job.id, null);
  } catch (e) {
    await finishJob(job.id, String(e));
    throw e;
  }
  return ((Date.now() - t) / 1000).toFixed(1);
}

const user = await upsertGithubUser({ githubId: "dev-scratch", login: "dev-scratch" });
const imp = await importFromInbox(user.id, path.basename(zip));
console.log(`scan took ${await runNext(handleScan)}s`);
const scanned = (await getImport(user.id, imp.id))!;
const convs = scanned.scan!.conversations;
const sel = convs.filter((c) => !c.isGroup && c.newMessages > 0);
console.log(`conversations: ${convs.length} (groups skipped: ${convs.filter((c) => c.isGroup).length}), importable: ${sel.length}`);
console.log(`messages: ${convs.reduce((n, c) => n + c.messages, 0)}, media files in backup: ${scanned.scan!.chatMediaFiles}`);

await queueCommit(user.id, imp.id, sel.map((c) => c.key));
console.log(`import took ${await runNext(handleCommit)}s`);
const done = (await getImport(user.id, imp.id))!;
console.log(`status: ${done.status}${done.error ? ` (${done.error})` : ""}`);
console.log(
  `new messages: ${done.stats?.conversations.reduce((n, c) => n + c.newMessages, 0)}, new media: ${done.stats?.conversations.reduce((n, c) => n + c.newMedia, 0)}, backfilled: ${done.stats?.backfilledMedia}`,
);
await getPool().end();
