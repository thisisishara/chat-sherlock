import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { getUserById } from "@/server/data/users";
import { getDb } from "@/server/db";
import { media } from "@/server/db/schema";
import { mediaAbsPath, storageRoot } from "@/server/importer/storage";

export const dynamic = "force-dynamic";

/** Serves one of the signed-in user's media files, with Range support for video/audio seeking. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await auth();
  const user = session?.user?.id ? await getUserById(session.user.id) : null;
  if (!user || user.approvalStatus !== "approved") return new NextResponse(null, { status: 401 });

  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) return new NextResponse(null, { status: 404 });
  const [row] = await getDb().select().from(media).where(and(eq(media.id, id), eq(media.userId, user.id))).limit(1);
  if (!row) return new NextResponse(null, { status: 404 });

  const abs = path.resolve(mediaAbsPath(row.storagePath));
  if (!abs.startsWith(storageRoot() + path.sep)) return new NextResponse(null, { status: 404 });
  const info = await stat(abs).catch(() => null);
  if (!info) return new NextResponse(null, { status: 404 });

  const headers: Record<string, string> = {
    "Content-Type": row.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=31536000, immutable", // content-addressed: bytes never change
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox", // never run anything from an exported file
  };
  const m = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") ?? "");
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : Math.max(0, info.size - Number(m[2]));
    const end = m[1] && m[2] ? Math.min(Number(m[2]), info.size - 1) : info.size - 1;
    if (start > end || start >= info.size) return new NextResponse(null, { status: 416, headers: { "Content-Range": `bytes */${info.size}` } });
    start = Math.max(0, start);
    return new NextResponse(Readable.toWeb(createReadStream(abs, { start, end })) as ReadableStream, {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${info.size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new NextResponse(Readable.toWeb(createReadStream(abs)) as ReadableStream, { headers: { ...headers, "Content-Length": String(info.size) } });
}
