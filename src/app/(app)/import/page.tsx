import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { UploadBox } from "@/components/import/upload-box";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatBytes, timeAgo } from "@/lib/format";
import { PLATFORMS } from "@/lib/platforms";
import { requireApprovedUser } from "@/server/auth/session";
import { listImports, listInboxFiles } from "@/server/data/imports";
import { importInboxFile } from "./actions";

export const dynamic = "force-dynamic";

export default async function ImportPage() {
  const user = await requireApprovedUser();
  const [history, inbox] = await Promise.all([listImports(user.id), listInboxFiles()]);

  return (
    <div className="space-y-8">
      <PageHeader title="Import" subtitle="Add a Snapchat backup or a generic JSON chat, then choose which conversations to import. Re-importing a newer export only adds what’s new." />
      <UploadBox />

      {inbox.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium">Inbox folder</h2>
          <p className="text-sm text-muted-foreground">Large backups can be dropped into the inbox folder and imported in place — no upload needed.</p>
          <ul className="divide-y rounded-xl border">
            {inbox.map((f) => (
              <li key={f.name} className="flex items-center justify-between gap-4 p-3 text-sm">
                <span>
                  <span className="font-medium">{f.name}</span> <span className="text-muted-foreground">· {PLATFORMS[f.platform].label} · {formatBytes(f.sizeBytes)}</span>
                </span>
                <form action={importInboxFile}>
                  <input type="hidden" name="name" value={f.name} />
                  <Button size="sm" variant="outline" type="submit">
                    Scan
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-medium">History</h2>
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">No imports yet.</p>
        ) : (
          <ul className="divide-y rounded-xl border">
            {history.map((i) => (
              <li key={i.id}>
                <Link href={`/import/${i.id}`} className="flex items-center justify-between gap-4 p-3 text-sm hover:bg-muted/50">
                  <span>
                    <span className="font-medium">{i.filename}</span> <span className="text-muted-foreground">· {PLATFORMS[i.platform].label} · {formatBytes(i.sizeBytes)} · {timeAgo(i.createdAt)}</span>
                  </span>
                  <Badge variant={i.status === "failed" ? "destructive" : i.status === "completed" ? "default" : "secondary"}>{i.status}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
