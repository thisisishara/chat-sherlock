import { contentHash, ExportFormatError, type Kind, type NormalizedConversation, type NormalizedMessage } from "./snapchat";

/**
 * Parser for the chat-sherlock generic JSON format (docs/generic-import-format.md).
 * Pure functions, no database access. Anything another platform exports can be converted to this.
 */

export const GENERIC_FORMAT = "chat-sherlock/v1";
/** Generic conversation keys are namespaced so they never merge with a Snapchat chat of the same name. */
export const GENERIC_KEY_PREFIX = "generic:";

const KINDS: readonly Kind[] = ["text", "media", "voice", "sticker", "share", "status", "other"];

export type GenericConversation = NormalizedConversation & { displayName: string };
export type GenericFile = { me: string; conversations: GenericConversation[] };

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

function parseTime(v: unknown, where: string): number {
  if (typeof v === "number" && Number.isFinite(v)) return Math.round(v); // epoch milliseconds
  if (typeof v === "string" && v.trim()) {
    const ms = Date.parse(v);
    if (Number.isFinite(ms)) return ms;
  }
  throw new ExportFormatError(`${where}: "at" must be an ISO 8601 date-time or epoch milliseconds`);
}

function normalizeOne(raw: Raw, me: string, index: number): GenericConversation {
  const where = `Conversation ${index + 1}`;
  if (!Array.isArray(raw.messages)) throw new ExportFormatError(`${where}: "messages" must be a list`);

  const rows = raw.messages.map((m: unknown, i) => {
    const at = `${where}, message ${i + 1}`;
    if (!isObj(m)) throw new ExportFormatError(`${at} is not an object`);
    if (typeof m.from !== "string" || !m.from.trim()) throw new ExportFormatError(`${at}: "from" is required`);
    const kind = m.kind === undefined ? "text" : m.kind;
    if (typeof kind !== "string" || !KINDS.includes(kind as Kind)) throw new ExportFormatError(`${at}: "kind" must be one of ${KINDS.join(", ")}`);
    if (m.text != null && typeof m.text !== "string") throw new ExportFormatError(`${at}: "text" must be a string`);
    return { ms: parseTime(m.at, at), sender: m.from.trim(), kind: kind as Kind, content: (m.text as string | null | undefined) ?? "" };
  });
  rows.sort((a, b) => a.ms - b.ms); // stable: same-millisecond messages keep file order

  const meLower = me.toLowerCase();
  const others = [...new Set(rows.filter((r) => r.sender.toLowerCase() !== meLower).map((r) => r.sender))];
  const rawKey = typeof raw.key === "string" && raw.key.trim() ? raw.key.trim() : typeof raw.with === "string" && raw.with.trim() ? raw.with.trim() : others[0];
  if (!rawKey) throw new ExportFormatError(`${where}: give it a "key" (no other participant to name it after)`);
  const key = GENERIC_KEY_PREFIX + rawKey;
  const displayName = typeof raw.displayName === "string" && raw.displayName.trim() ? raw.displayName.trim() : rawKey;

  const seen = new Map<string, number>();
  const messages: NormalizedMessage[] = rows.map((r) => {
    const mediaType = r.kind.toUpperCase();
    const tuple = `${r.sender}\u0000${r.ms}\u0000${mediaType}\u0000${r.content}`;
    const ordinal = seen.get(tuple) ?? 0;
    seen.set(tuple, ordinal + 1);
    const isMe = r.sender.toLowerCase() === meLower;
    return {
      sentAtMs: r.ms,
      senderIsMe: isMe,
      senderUsername: isMe ? me : r.sender,
      kind: r.kind,
      mediaType,
      body: r.content === "" ? null : r.content,
      isSaved: false,
      mediaIds: [],
      contentHash: contentHash(key, r.sender.toLowerCase(), r.ms, mediaType, r.content, ordinal),
    };
  });

  return { key, displayName, isGroup: others.length > 1, meUsername: me, messages };
}

/**
 * Accepts either the full format `{ format, me, conversations: [...] }` or a single chat
 * `{ me, with?, messages: [...] }`.
 */
export function parseGeneric(input: unknown): GenericFile {
  if (!isObj(input)) throw new ExportFormatError("The file must contain a JSON object");
  if (input.format !== undefined && input.format !== GENERIC_FORMAT) throw new ExportFormatError(`Unsupported "format": expected "${GENERIC_FORMAT}"`);
  if (typeof input.me !== "string" || !input.me.trim()) throw new ExportFormatError(`"me" is required: your own name exactly as it appears in "from"`);
  const me = input.me.trim();

  const list: unknown[] = Array.isArray(input.conversations) ? input.conversations : Array.isArray(input.messages) ? [input] : [];
  if (list.length === 0) throw new ExportFormatError(`No conversations found: add "conversations": [...] (or "messages": [...] for a single chat)`);

  const conversations = list.map((c, i) => {
    if (!isObj(c)) throw new ExportFormatError(`Conversation ${i + 1} is not an object`);
    return normalizeOne(c, me, i);
  });
  const keys = new Set<string>();
  for (const c of conversations) {
    if (keys.has(c.key)) throw new ExportFormatError(`Two conversations share the key "${c.key.slice(GENERIC_KEY_PREFIX.length)}"; merge them or give each a unique "key"`);
    keys.add(c.key);
  }
  return { me, conversations };
}

export function parseGenericText(text: string): GenericFile {
  let data: unknown;
  try {
    data = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    throw new ExportFormatError(`Not valid JSON: ${e instanceof Error ? e.message : String(e)}`);
  }
  return parseGeneric(data);
}
