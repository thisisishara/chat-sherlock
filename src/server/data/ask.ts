import "server-only";
import { getPool } from "../db";
import { scopeSchema, type AskMessage, type Scope } from "../ask/types";

export type ThreadSummary = { id: string; title: string; scope: Scope; updatedAt: Date };

export async function listThreads(userId: string): Promise<ThreadSummary[]> {
  const r = await getPool().query("select id, title, scope, updated_at from ask_threads where user_id = $1 order by updated_at desc limit 50", [userId]);
  return r.rows.map((x) => ({ id: x.id, title: x.title, scope: scopeSchema.parse(x.scope), updatedAt: x.updated_at }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- pg rows are untyped
const toMessage = (r: Record<string, any>): AskMessage => ({
  id: Number(r.id),
  role: r.role,
  content: r.content,
  scope: r.scope ? scopeSchema.parse(r.scope) : null,
  sources: r.sources ?? [],
  steps: r.steps ?? [],
  provider: r.provider,
  model: r.model,
  keySource: r.key_source,
  createdAt: r.created_at,
});

export async function getMessage(userId: string, id: number): Promise<AskMessage | null> {
  const m = await getPool().query("select id, role, content, scope, sources, steps, provider, model, key_source, created_at from ask_messages where id = $1 and user_id = $2", [id, userId]);
  return m.rows[0] ? toMessage(m.rows[0]) : null;
}

export async function getThread(userId: string, id: string): Promise<{ thread: ThreadSummary; messages: AskMessage[] } | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const t = await getPool().query("select id, title, scope, updated_at from ask_threads where id = $1 and user_id = $2", [id, userId]);
  if (!t.rows[0]) return null;
  const m = await getPool().query(
    "select id, role, content, scope, sources, steps, provider, model, key_source, created_at from ask_messages where thread_id = $1 and user_id = $2 order by id",
    [id, userId],
  );
  return {
    thread: { id: t.rows[0].id, title: t.rows[0].title, scope: scopeSchema.parse(t.rows[0].scope), updatedAt: t.rows[0].updated_at },
    messages: m.rows.map(toMessage),
  };
}

export async function deleteThread(userId: string, id: string) {
  await getPool().query("delete from ask_threads where id = $1 and user_id = $2", [id, userId]);
}
