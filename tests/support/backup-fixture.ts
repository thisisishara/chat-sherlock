import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { once } from "node:events";
import { ZipFile } from "yazl";

export type FixtureMessage = {
  from: string;
  type?: string;
  content?: string | null;
  me?: boolean;
  ms: number;
  saved?: boolean;
  mediaIds?: string[];
  title?: string | null;
};

export type FixtureBackup = {
  conversations: Record<string, FixtureMessage[]>;
  media?: Record<string, Buffer>; // media id -> bytes (written as chat_media/<date>_<id>.jpg)
  friends?: Record<string, string>; // username -> display name
  newestFirst?: boolean;
};

const raw = (m: FixtureMessage) => ({
  From: m.from,
  "Media Type": m.type ?? "TEXT",
  Created: new Date(m.ms).toISOString().replace("T", " ").slice(0, 19) + " UTC",
  Content: m.content === undefined ? "" : m.content,
  "Conversation Title": m.title ?? null,
  IsSender: m.me ?? false,
  "Created(microseconds)": m.ms,
  IsSaved: m.saved ?? false,
  "Media IDs": (m.mediaIds ?? []).join(" | "),
});

/** Writes a small zip in the same layout as a real Snapchat export. */
export async function writeBackupZip(file: string, b: FixtureBackup) {
  await mkdir(path.dirname(file), { recursive: true });
  const zip = new ZipFile();
  const out = createWriteStream(file);
  zip.outputStream.pipe(out);
  const history: Record<string, unknown[]> = {};
  for (const [key, msgs] of Object.entries(b.conversations)) {
    const rows = msgs.map(raw);
    history[key] = b.newestFirst === false ? rows : rows.reverse();
  }
  zip.addBuffer(Buffer.from(JSON.stringify(history)), "json/chat_history.json");
  zip.addBuffer(Buffer.from(JSON.stringify({ Friends: Object.entries(b.friends ?? {}).map(([u, n]) => ({ Username: u, "Display Name": n })) })), "json/friends.json");
  zip.addBuffer(Buffer.from("<html></html>"), "index.html");
  for (const [id, bytes] of Object.entries(b.media ?? {})) zip.addBuffer(bytes, `chat_media/2026-01-01_${id}.jpg`);
  zip.end();
  await once(out, "close");
}
