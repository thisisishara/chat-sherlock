import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getEnv } from "../env";

/** AES-256-GCM with a key derived from APP_ENCRYPTION_KEY. Losing that env var makes stored user keys unreadable. */
function key(): Buffer {
  const secret = getEnv().APP_ENCRYPTION_KEY;
  if (!secret) throw new Error("APP_ENCRYPTION_KEY is not set, so API keys cannot be stored.");
  return createHash("sha256").update(secret).digest();
}

export function encrypt(plaintext: string) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ciphertext = Buffer.concat([c.update(plaintext, "utf8"), c.final()]);
  return { ciphertext, iv, tag: c.getAuthTag() };
}

export function decrypt(p: { ciphertext: Buffer; iv: Buffer; tag: Buffer }): string {
  const d = createDecipheriv("aes-256-gcm", key(), p.iv);
  d.setAuthTag(p.tag);
  return Buffer.concat([d.update(p.ciphertext), d.final()]).toString("utf8");
}
