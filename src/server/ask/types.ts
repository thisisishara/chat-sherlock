import { z } from "zod";

const uuid = z.string().regex(/^[0-9a-f-]{36}$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const scopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }),
  z.object({ kind: z.literal("chat"), conversationId: uuid }),
  z.object({ kind: z.literal("selection"), conversationId: uuid, messageIds: z.array(z.number().int().positive()).min(1).max(500) }),
  z.object({ kind: z.literal("period"), conversationId: uuid.nullable(), from: day, to: day }),
]);
export type Scope = z.infer<typeof scopeSchema>;

export type SourceKind = "window" | "message" | "event" | "selection" | "summary" | "dossier";
export type Source = {
  n: number;
  kind: SourceKind;
  conversationId: string;
  conversationName: string;
  /** Message to jump to ("Open in chat"). */
  messageId: number | null;
  startMs: number | null;
  endMs: number | null;
  text: string;
};

export type AskMessage = {
  id: number;
  role: "user" | "assistant";
  content: string;
  scope: Scope | null;
  sources: Source[];
  steps: { tool: string; args: string; headline: string; ok: boolean; ms: number }[];
  provider: string | null;
  model: string | null;
  keySource: string | null;
  createdAt: Date;
};

/** Progress events streamed to the browser while an answer is being researched. */
export type AskEvent =
  | { type: "note"; text: string }
  | { type: "step"; id: string; tool: string; args: string; state: "running" }
  | { type: "step"; id: string; tool: string; args: string; state: "done"; ok: boolean; headline: string; ms: number };
