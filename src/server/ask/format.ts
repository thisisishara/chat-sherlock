export type FmtMessage = { id: number; conversationId: string; conversationName: string; sentAtMs: number; senderIsMe: boolean; kind: string; body: string | null };

const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

export function formatLine(m: FmtMessage, mark = false): string {
  const text = m.body?.trim() ? m.body.trim().slice(0, 1500) : `[${m.kind === "text" ? "empty" : m.kind}]`;
  return `${mark ? "▶ " : ""}[${stamp(m.sentAtMs)}] ${m.senderIsMe ? "Me" : m.conversationName}: ${text}`;
}

/** Splits messages (oldest → newest, one conversation at a time) into chunks of at most `maxChars` characters. */
export function chunkMessages(messages: FmtMessage[], maxChars: number, marked: Set<number> = new Set()): { messages: FmtMessage[]; text: string }[] {
  const out: { messages: FmtMessage[]; text: string }[] = [];
  let cur: FmtMessage[] = [];
  let lines: string[] = [];
  let size = 0;
  const flush = () => {
    if (cur.length) out.push({ messages: cur, text: lines.join("\n") });
    cur = [];
    lines = [];
    size = 0;
  };
  for (const m of messages) {
    const line = formatLine(m, marked.has(m.id));
    if (cur.length && (size + line.length > maxChars || cur[0].conversationId !== m.conversationId)) flush();
    cur.push(m);
    lines.push(line);
    size += line.length + 1;
  }
  flush();
  return out;
}

export const periodBounds = (from: string, to: string) => ({
  fromMs: Date.parse(`${from}T00:00:00Z`),
  toMs: Date.parse(`${to}T00:00:00Z`) + 86_400_000, // exclusive
});
