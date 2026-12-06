import Link from "next/link";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/import/auto-refresh";
import { SelectionTable } from "@/components/import/selection-table";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { formatBytes } from "@/lib/format";
import { PLATFORMS } from "@/lib/platforms";
import { requireApprovedUser } from "@/server/auth/session";
import { getImport } from "@/server/data/imports";
import { discard, rescan } from "../actions";

export const dynamic = "force-dynamic";

export default async function ImportDetail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireApprovedUser();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const imp = await getImport(user.id, id);
  if (!imp) notFound();

  const running = imp.status === "uploading" || imp.status === "uploaded" || imp.status === "scanning" || imp.status === "importing";
  const p = imp.progress;
  const pct = p && p.total > 0 ? Math.round((p.done / p.total) * 100) : null;

  return (
    <div className="space-y-6">
      {running && <AutoRefresh />}
      <PageHeader title={imp.filename} subtitle={`${PLATFORMS[imp.platform].label} · ${formatBytes(imp.sizeBytes)} · ${imp.source === "inbox" ? "from inbox folder" : "uploaded"}`}>
        <Badge variant={imp.status === "failed" ? "destructive" : "secondary"}>{imp.status}</Badge>
      </PageHeader>

      {running && (
        <div className="space-y-2 rounded-xl border p-4">
          <p className="text-sm">
            {imp.status === "importing" ? "Importing" : "Scanning"}
            {p?.label ? ` — ${p.label}` : p?.phase ? ` — ${p.phase}` : "…"}
            {pct !== null && ` (${pct}%)`}
          </p>
          <Progress value={pct ?? null} />
        </div>
      )}

      {imp.status === "failed" && (
        <div className="space-y-3 rounded-xl border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{imp.error ?? "Import failed."}</p>
          <div className="flex gap-2">
            <form action={rescan.bind(null, imp.id)}>
              <Button size="sm" variant="outline" type="submit">Retry scan</Button>
            </form>
            <form action={discard.bind(null, imp.id)}>
              <Button size="sm" variant="ghost" type="submit">Discard</Button>
            </form>
          </div>
        </div>
      )}

      {imp.status === "scanned" && imp.scan && (
        <>
          <p className="text-sm text-muted-foreground">
            {imp.scan.conversations.length} conversations found{imp.scan.meUsername ? ` for ${imp.scan.meUsername}` : ""}{imp.platform === "snapchat" ? ` · ${imp.scan.chatMediaFiles.toLocaleString()} media files in this backup` : ""}.
          </p>
          <SelectionTable importId={imp.id} conversations={imp.scan.conversations} />
          <form action={discard.bind(null, imp.id)}>
            <Button size="sm" variant="ghost" type="submit">Discard this import</Button>
          </form>
        </>
      )}

      {imp.status === "completed" && imp.stats && (
        <div className="space-y-4">
          <ul className="divide-y rounded-xl border text-sm">
            {imp.stats.conversations.map((c) => {
              const name = imp.scan?.conversations.find((x) => x.key === c.key)?.displayName ?? c.key;
              return (
                <li key={c.key} className="flex justify-between p-3">
                  <span className="font-medium">{name}</span>
                  <span className="text-muted-foreground">
                    +{c.newMessages.toLocaleString()} new · {c.existingMessages.toLocaleString()} already there · {c.newMedia} messages with media
                  </span>
                </li>
              );
            })}
          </ul>
          {imp.stats.backfilledMedia > 0 && (
            <p className="text-sm text-muted-foreground">{imp.stats.backfilledMedia} media files from this backup were linked to messages imported earlier.</p>
          )}
          <div className="flex gap-2">
            <Button nativeButton={false} render={<Link href="/" />}>Open library</Button>
            <Button variant="outline" nativeButton={false} render={<Link href="/import" />}>Import another</Button>
          </div>
        </div>
      )}
    </div>
  );
}
