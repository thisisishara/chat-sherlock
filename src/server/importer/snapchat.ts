import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import { streamObject } from "stream-json/streamers/stream-object.js";

/**
 * Parser for Snapchat "My Data" json/chat_history.json. See docs/snapchat-export-format.md.
 * Pure functions + a stream reader, no database access, so it is easy to fixture-test.
 */

export type Kind = "text" | "media" | "voice" | "sticker" | "share" | "status" | "other";

export type NormalizedMessage = {
  sentAtMs: number;
  senderIsMe: boolean;
  senderUsername: string;
  kind: Kind;
  mediaType: string;
  body: string | null;
  isSaved: boolean;
  mediaIds: string[];
  contentHash: Buffer;
};

export type NormalizedConversation = {
  key: string;
  isGroup: boolean;
  meUsername: string | null;
  messages: NormalizedMessage[]; // oldest first
};

export class ExportFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExportFormatError";
  }
}

export function kindOf(mediaType: string): Kind {
  if (mediaType === "TEXT" || mediaType === "BOTRESPONSE") return "text";
  if (mediaType === "MEDIA") return "media";
  if (mediaType === "NOTE") return "voice";
  if (mediaType === "STICKER") return "sticker";
  if (mediaType === "SHARE") return "share";
  if (mediaType.startsWith("STATUS")) return "status";
  return "other";
}

/** "a | b | c" -> ["a","b","c"] */
export function parseMediaIds(s: string | null | undefined): string[] {
  if (!s) return [];
  return [...new Set(s.split("|").map((x) => x.trim()).filter(Boolean))];
}

/** The media id of a chat_media file: the part after the first "_" up to the first ".". */
export function mediaIdFromFileName(name: string): string | null {
  const base = name.split("/").pop() ?? name;
  const i = base.indexOf("_");
  if (i < 0) return null;
  const rest = base.slice(i + 1);
  const dot = rest.indexOf(".");
  const id = dot < 0 ? rest : rest.slice(0, dot);
  return id || null;
}

export function contentHash(key: string, sender: string, ms: number, mediaType: string, content: string, ordinal: number): Buffer {
  return createHash("sha256").update([key, sender, String(ms), mediaType, content, String(ordinal)].join("\u0000")).digest();
}

type Raw = Record<string, unknown>;

function str(v: unknown, field: string, key: string, i: number): string {
  if (typeof v !== "string") throw new ExportFormatError(`Conversation #${key.length}: message ${i} has no string "${field}"`);
  return v;
}

export function normalizeConversation(key: string, rawMessages: unknown): NormalizedConversation {
  if (!Array.isArray(rawMessages)) throw new ExportFormatError("A conversation in chat_history.json is not a list of messages");

  let me: string | null = null;
  let titled = false;
  const others = new Set<string>();

  const rows = rawMessages.map((r: Raw, i) => {
    if (typeof r !== "object" || r === null) throw new ExportFormatError(`Message ${i} is not an object`);
    const ms = r["Created(microseconds)"];
    if (typeof ms !== "number" || !Number.isFinite(ms)) throw new ExportFormatError(`Message ${i} has no numeric "Created(microseconds)"`);
    const sender = str(r["From"], "From", key, i);
    const isMe = r["IsSender"] === true;
    if (isMe) me ??= sender;
    else others.add(sender);
    if (r["Conversation Title"] != null) titled = true;
    return {
      ms,
      sender,
      isMe,
      mediaType: str(r["Media Type"], "Media Type", key, i),
      content: typeof r["Content"] === "string" ? (r["Content"] as string) : "",
      saved: r["IsSaved"] === true,
      mediaIds: parseMediaIds(typeof r["Media IDs"] === "string" ? (r["Media IDs"] as string) : ""),
    };
  });

  // Files are usually newest-first. Make oldest-first and break millisecond ties by original order.
  if (rows.length > 1 && rows[0].ms > rows[rows.length - 1].ms) rows.reverse();
  rows.sort((a, b) => a.ms - b.ms); // stable

  const seen = new Map<string, number>();
  const messages: NormalizedMessage[] = rows.map((r) => {
    const tuple = `${r.sender}\u0000${r.ms}\u0000${r.mediaType}\u0000${r.content}`;
    const ordinal = seen.get(tuple) ?? 0;
    seen.set(tuple, ordinal + 1);
    return {
      sentAtMs: r.ms,
      senderIsMe: r.isMe,
      senderUsername: r.sender,
      kind: kindOf(r.mediaType),
      mediaType: r.mediaType,
      body: r.content === "" ? null : r.content,
      isSaved: r.saved,
      mediaIds: r.mediaIds,
      contentHash: contentHash(key, r.sender, r.ms, r.mediaType, r.content, ordinal),
    };
  });

  return { key, isGroup: titled || others.size > 1, meUsername: me, messages };
}

/** Streams `{ key, value }` for each top-level conversation without loading the whole file. */
export async function* readChatHistory(input: Readable): AsyncGenerator<{ key: string; value: unknown }> {
  const stream = streamObject.withParserAsStream();
  input.on("error", (e) => stream.destroy(e));
  input.pipe(stream);
  for await (const item of stream as AsyncIterable<{ key: string; value: unknown }>) yield item;
}

export function isMediaKind(kind: Kind): boolean {
  return kind === "media" || kind === "voice" || kind === "sticker";
}
