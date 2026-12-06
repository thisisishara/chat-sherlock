import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { getEnv } from "../env";

export const storageRoot = () => path.resolve(getEnv().LOCAL_STORAGE_DIR);
export const inboxDir = () => path.resolve(getEnv().LOCAL_INBOX_DIR);
export const stagingDir = (importId: string) => path.join(storageRoot(), "staging", importId);
export const mediaAbsPath = (relative: string) => path.join(storageRoot(), relative);

const MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  mp4: "video/mp4",
  mov: "video/quicktime",
  m4a: "audio/mp4",
  aac: "audio/aac",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
};

export function mimeForExt(ext: string): string {
  return MIME[ext.toLowerCase()] ?? "application/octet-stream";
}

/** File extension of a chat_media entry: everything after the first "." of the file name part. */
export function extOf(fileName: string): string {
  const base = fileName.split("/").pop() ?? fileName;
  const lastDot = base.lastIndexOf(".");
  return lastDot < 0 ? "bin" : base.slice(lastDot + 1).toLowerCase();
}

export type StoredFile = { sha256: string; bytes: number; relativePath: string };

/**
 * Streams `input` to disk while hashing, then moves it to its content-addressed location
 * media/<user>/<sha[0:2]>/<sha>.<ext>. If that file already exists the new copy is dropped.
 */
export async function storeMedia(userId: string, input: Readable, ext: string): Promise<StoredFile> {
  const tmpDir = path.join(storageRoot(), "staging", "_tmp");
  await mkdir(tmpDir, { recursive: true });
  const tmp = path.join(tmpDir, randomUUID());
  const hash = createHash("sha256");
  let bytes = 0;
  input.on("data", (c: Buffer) => {
    hash.update(c);
    bytes += c.length;
  });
  await pipeline(input, createWriteStream(tmp));
  const sha256 = hash.digest("hex");
  const relativePath = path.join("media", userId, sha256.slice(0, 2), `${sha256}.${ext}`);
  const abs = mediaAbsPath(relativePath);
  await mkdir(path.dirname(abs), { recursive: true });
  if (await stat(abs).then(() => true, () => false)) await rm(tmp);
  else await rename(tmp, abs);
  return { sha256, bytes, relativePath };
}
