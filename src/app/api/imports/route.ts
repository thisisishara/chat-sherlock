import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Transform } from "node:stream";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getUserById } from "@/server/data/users";
import { createImport, queueScan } from "@/server/data/imports";
import { getEnv } from "@/server/env";
import { isPlatform, PLATFORMS } from "@/lib/platforms";
import { stagingDir } from "@/server/importer/storage";
import { getDb } from "@/server/db";
import { imports } from "@/server/db/schema";
import { eq } from "drizzle-orm";

export const dynamic = "force-dynamic";

/**
 * Raw-body upload: `POST /api/imports?filename=mydata.zip&platform=snapchat` with the file as the request body.
 * `platform` picks the import adapter (default snapchat) and must match the file extension.
 * Excluded from the proxy matcher (src/proxy.ts) so Next does not buffer the body; auth is checked here.
 */
export async function POST(request: Request) {
  const session = await auth();
  const user = session?.user?.id ? await getUserById(session.user.id) : null;
  if (!user || user.approvalStatus !== "approved") return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const platform = params.get("platform") ?? "snapchat";
  if (!isPlatform(platform)) return NextResponse.json({ error: "Unknown import platform" }, { status: 400 });
  const { label, extension } = PLATFORMS[platform];
  const filename = path.basename(params.get("filename") ?? `backup${extension}`).slice(0, 200);
  if (!filename.toLowerCase().endsWith(extension)) return NextResponse.json({ error: `${label} imports must be a ${extension} file` }, { status: 400 });
  if (!request.body) return NextResponse.json({ error: "Empty body" }, { status: 400 });

  const maxBytes = getEnv().MAX_UPLOAD_GB * 1024 ** 3;
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return NextResponse.json({ error: `File is larger than the ${getEnv().MAX_UPLOAD_GB} GB limit` }, { status: 413 });

  const imp = await createImport(user.id, { filename, source: "upload", platform, filePath: null, sizeBytes: null, status: "uploading" });
  const dir = stagingDir(imp.id);
  const dest = path.join(dir, `backup${extension}`);
  let bytes = 0;
  try {
    await mkdir(dir, { recursive: true });
    const limiter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        bytes += chunk.length;
        if (bytes > maxBytes) return cb(new Error("too-large"));
        cb(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(request.body as import("node:stream/web").ReadableStream), limiter, createWriteStream(dest));
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    await getDb().delete(imports).where(eq(imports.id, imp.id));
    const tooLarge = e instanceof Error && e.message === "too-large";
    return NextResponse.json({ error: tooLarge ? "File is larger than the upload limit" : "Upload failed" }, { status: tooLarge ? 413 : 500 });
  }
  await getDb().update(imports).set({ filePath: dest, sizeBytes: bytes, status: "uploaded", updatedAt: new Date() }).where(eq(imports.id, imp.id));
  await queueScan(user.id, imp.id);
  return NextResponse.json({ id: imp.id });
}
