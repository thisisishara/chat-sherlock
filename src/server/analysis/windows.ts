export type WindowInput = { id: number; sentAtMs: number; senderIsMe: boolean; body: string };
export type BuiltWindow = { messageIds: number[]; startMs: number; endMs: number; text: string };

const OVERLAP_MESSAGES = 2;
const MAX_LINE_CHARS = 1200;
const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

/**
 * Groups consecutive text messages (oldest → newest) into windows: a long silence starts a fresh window,
 * and a window that would exceed `maxChars` is closed and the next one re-uses the last two messages
 * so context isn't cut mid-exchange.
 */
export function buildWindows(messages: WindowInput[], opts: { partner: string; gapMs: number; maxChars: number }): BuiltWindow[] {
  const out: BuiltWindow[] = [];
  let cur: { m: WindowInput; line: string }[] = [];
  let chars = 0;

  const flush = () => {
    if (cur.length === 0) return;
    out.push({
      messageIds: cur.map((c) => c.m.id),
      startMs: cur[0].m.sentAtMs,
      endMs: cur[cur.length - 1].m.sentAtMs,
      text: `[${stamp(cur[0].m.sentAtMs)}]\n${cur.map((c) => c.line).join("\n")}`,
    });
  };

  for (const m of messages) {
    const body = m.body.trim();
    if (!body) continue;
    const line = `${m.senderIsMe ? "Me" : opts.partner}: ${body.length > MAX_LINE_CHARS ? `${body.slice(0, MAX_LINE_CHARS)}…` : body}`;
    const last = cur[cur.length - 1];
    if (last && m.sentAtMs - last.m.sentAtMs > opts.gapMs) {
      flush();
      cur = [];
      chars = 0;
    } else if (last && chars + line.length > opts.maxChars) {
      flush();
      cur = cur.slice(-OVERLAP_MESSAGES);
      chars = cur.reduce((n, c) => n + c.line.length + 1, 0);
    }
    cur.push({ m, line });
    chars += line.length + 1;
  }
  flush();
  return out;
}
