import "server-only";
import { getPool } from "../db";
import type { AiDeps } from "../ai/types";
import { getMessage } from "../data/ask";
import { prepareAsk, type AskInput } from "./answer";
import type { AskEvent, AskMessage } from "./types";

export type RunState = { id: string; status: "running" | "done" | "error" | "stopped"; events: AskEvent[]; error: string | null };

// Runs live in this server process; the table only records their progress. Kept on globalThis so dev reloads keep them.
const g = globalThis as unknown as { __askRuns?: Map<string, AbortController> };
const active = (g.__askRuns ??= new Map<string, AbortController>());

export class BusyError extends Error {}

const rowToState = (r: Record<string, unknown>): RunState => ({ id: String(r.id), status: r.status as RunState["status"], events: (r.events as AskEvent[]) ?? [], error: (r.error as string | null) ?? null });

/**
 * Starts researching an answer in the background and returns right away.
 * Throws BusyError when this thread is already researching, or a plain Error for an invalid request.
 */
export async function startRun(userId: string, input: AskInput, deps: AiDeps): Promise<{ runId: string; threadId: string; userMessageId: number }> {
  const pool = getPool();
  if (input.threadId && /^[0-9a-f-]{36}$/.test(input.threadId)) {
    const busy = await getRunState(userId, input.threadId);
    if (busy?.status === "running") throw new BusyError("This conversation is still researching. Wait for it to finish or stop it.");
  }
  const prepared = await prepareAsk(userId, input, deps);
  let runId: string;
  try {
    runId = (await pool.query("insert into ask_runs (user_id, thread_id) values ($1, $2) returning id", [userId, prepared.threadId])).rows[0].id as string;
  } catch {
    // Lost a race with another request for the same thread: undo the question we just stored.
    if (!input.retry) await pool.query("delete from ask_messages where id = $1 and user_id = $2", [prepared.userMessageId, userId]);
    throw new BusyError("This conversation is still researching. Wait for it to finish or stop it.");
  }
  const ac = new AbortController();
  active.set(runId, ac);

  // Events are written in order; a failed write must not break the research.
  let chain: Promise<unknown> = Promise.resolve();
  const append = (e: AskEvent) => {
    chain = chain.then(() => pool.query("update ask_runs set events = events || $2::jsonb where id = $1", [runId, JSON.stringify([e])])).catch(() => {});
  };

  void (async () => {
    try {
      const r = await prepared.execute({ onEvent: append, signal: ac.signal });
      await chain;
      await pool.query("update ask_runs set status = 'done', message_id = $2, finished_at = now() where id = $1", [runId, r.messageId]);
    } catch (e) {
      await chain;
      const stopped = ac.signal.aborted;
      await pool
        .query("update ask_runs set status = $2, error = $3, finished_at = now() where id = $1", [runId, stopped ? "stopped" : "error", stopped ? null : e instanceof Error ? e.message.slice(0, 400) : "Something went wrong"])
        .catch(() => {});
    } finally {
      active.delete(runId);
    }
  })();
  return { runId, threadId: prepared.threadId, userMessageId: prepared.userMessageId };
}

/** The latest run of a thread. A "running" run that this process doesn't know about was cut off by a restart. */
export async function getRunState(userId: string, threadId: string): Promise<RunState | null> {
  const pool = getPool();
  const r = await pool.query("select id, status, events, error from ask_runs where thread_id = $1 and user_id = $2 order by started_at desc limit 1", [threadId, userId]);
  if (!r.rows[0]) return null;
  if (r.rows[0].status === "running" && !active.has(r.rows[0].id)) {
    await pool.query("update ask_runs set status = 'error', error = 'This answer was interrupted because the server restarted. Ask again.', finished_at = now() where id = $1 and status = 'running'", [r.rows[0].id]);
    return getRunState(userId, threadId);
  }
  return rowToState(r.rows[0]);
}

/** Run state plus, once finished, the stored answer. */
export async function getRunView(userId: string, threadId: string): Promise<{ run: RunState | null; message: AskMessage | null }> {
  const run = await getRunState(userId, threadId);
  if (!run || run.status !== "done") return { run, message: null };
  const row = await getPool().query("select message_id from ask_runs where id = $1", [run.id]);
  const id = row.rows[0]?.message_id ? Number(row.rows[0].message_id) : null;
  return { run, message: id ? await getMessage(userId, id) : null };
}

export async function stopRun(userId: string, threadId: string): Promise<boolean> {
  const r = await getPool().query("select id from ask_runs where thread_id = $1 and user_id = $2 and status = 'running'", [threadId, userId]);
  const ac = r.rows[0] ? active.get(r.rows[0].id) : undefined;
  ac?.abort();
  return !!ac;
}

/** Threads of this user that are researching right now. */
export async function runningThreads(userId: string): Promise<string[]> {
  const r = await getPool().query("select id, thread_id from ask_runs where user_id = $1 and status = 'running'", [userId]);
  return r.rows.filter((x) => active.has(x.id)).map((x) => x.thread_id as string);
}
