import Link from "next/link";
import { notFound } from "next/navigation";
import { MediaGallery } from "@/components/chat/media-gallery";
import { Badge } from "@/components/ui/badge";
import { requireApprovedUser } from "@/server/auth/session";
import { galleryCounts, getConversation, listConversationMedia, type MediaKind } from "@/server/data/messages";

export const dynamic = "force-dynamic";

const KINDS: { id: MediaKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "image", label: "Photos" },
  { id: "video", label: "Videos" },
  { id: "audio", label: "Audio" },
];

export default async function ChatMediaPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ kind?: string }> }) {
  const user = await requireApprovedUser();
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const convo = await getConversation(user.id, id);
  if (!convo) notFound();

  const kind = (KINDS.find((k) => k.id === sp.kind)?.id ?? "all") as MediaKind;
  const [counts, page] = await Promise.all([galleryCounts(user.id, id), listConversationMedia(user.id, id, { kind })]);
  const total = counts.image + counts.video + counts.audio + counts.other;
  const count = (k: MediaKind) => (k === "all" ? total : counts[k]);

  return (
    <div className="space-y-4">
      <div>
        <Link href={`/chat/${id}`} className="text-xs text-muted-foreground hover:underline">← Back to chat</Link>
        <h1 className="text-2xl font-semibold tracking-tight">Media · {convo.displayName}</h1>
        <p className="text-sm text-muted-foreground">
          {total.toLocaleString()} file{total === 1 ? "" : "s"} available
          {counts.missing > 0 && <> · <Badge variant="outline">{counts.missing.toLocaleString()} missing from your backups</Badge></>}
        </p>
      </div>
      <div className="flex gap-1">
        {KINDS.map((k) => (
          <Link
            key={k.id}
            href={k.id === "all" ? `/chat/${id}/media` : `/chat/${id}/media?kind=${k.id}`}
            className={`rounded-lg px-3 py-1.5 text-sm ${k.id === kind ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
          >
            {k.label} <span className="opacity-70">{count(k.id)}</span>
          </Link>
        ))}
      </div>
      <MediaGallery key={kind} conversationId={id} kind={kind} initial={page} partner={convo.displayName} />
    </div>
  );
}
