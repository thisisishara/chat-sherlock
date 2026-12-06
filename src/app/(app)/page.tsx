import Link from "next/link";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { requireApprovedUser } from "@/server/auth/session";
import { listConversations } from "@/server/data/conversations";

export const dynamic = "force-dynamic";

export default async function LibraryPage() {
  const user = await requireApprovedUser();
  const convos = await listConversations(user.id);

  if (convos.length === 0) {
    return (
      <div>
        <PageHeader title="Library" subtitle="No conversations yet." />
        <div className="space-y-3 rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
          <p>Import a Snapchat backup or a generic JSON chat to get started.</p>
          <Button nativeButton={false} render={<Link href="/import" />}>Import a backup</Button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <PageHeader title="Library" subtitle={`${convos.length} conversations`}>
        <Button variant="outline" nativeButton={false} render={<Link href="/import" />}>Import</Button>
      </PageHeader>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {convos.map((c) => (
          <Link key={c.id} href={`/chat/${c.id}`} className="block space-y-2 rounded-xl border p-4 transition-colors hover:bg-muted/50">
            <div className="font-medium">{c.displayName}</div>
            <div className="text-xs text-muted-foreground">@{c.counterpartUsername}</div>
            <div className="text-sm tabular-nums">{c.messageCount.toLocaleString()} messages</div>
            <div className="text-xs text-muted-foreground">
              {formatDate(c.firstMessageAt)} → {formatDate(c.lastMessageAt)}
            </div>
            {c.mediaTotal > 0 && (
              <Badge variant={c.mediaMissing > 0 ? "outline" : "secondary"}>
                {c.mediaTotal - c.mediaMissing}/{c.mediaTotal} media
                {c.mediaMissing > 0 && ` · ${c.mediaMissing} missing`}
              </Badge>
            )}
          </Link>
        ))}
      </div>
    </div>
  );
}
