"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { ChevronLeftIcon, ChevronRightIcon, Loader2Icon, MicIcon, PlayIcon } from "lucide-react";
import { loadMoreMedia } from "@/app/(app)/chat/[id]/media/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import type { GalleryItem, MediaKind } from "@/server/data/messages";

const when = (ms: number) => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function Thumb({ item, onOpen }: { item: GalleryItem; onOpen: () => void }) {
  const src = `/api/media/${item.mediaId}`;
  return (
    <button type="button" onClick={onOpen} className="group relative aspect-square overflow-hidden rounded-lg bg-muted text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
      {item.mime.startsWith("image/") ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" decoding="async" className="size-full object-cover transition-transform group-hover:scale-105" />
      ) : item.mime.startsWith("video/") ? (
        <>
          <video src={`${src}#t=0.1`} preload="metadata" muted className="size-full object-cover" />
          <PlayIcon className="absolute left-1/2 top-1/2 size-8 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/50 p-1.5 text-white" />
        </>
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-1 text-muted-foreground">
          <MicIcon className="size-7" />
          <span className="text-xs">{item.mime.startsWith("audio/") ? "Audio" : "File"}</span>
        </div>
      )}
      <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/60 to-transparent px-2 pb-1 pt-4 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100" suppressHydrationWarning>
        {new Date(item.sentAtMs).toLocaleDateString()}
      </span>
    </button>
  );
}

export function MediaGallery({
  conversationId,
  kind,
  initial,
  partner,
}: {
  conversationId: string;
  kind: MediaKind;
  initial: { items: GalleryItem[]; hasMore: boolean };
  partner: string;
}) {
  const [items, setItems] = useState(initial.items);
  const [hasMore, setHasMore] = useState(initial.hasMore);
  const [open, setOpen] = useState<number | null>(null);
  const [pending, start] = useTransition();
  const sentinel = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const itemsRef = useRef(items);
  useEffect(() => {
    itemsRef.current = items;
  });

  const more = useCallback(() => {
    const last = itemsRef.current[itemsRef.current.length - 1];
    if (!last || busy.current) return;
    busy.current = true;
    start(async () => {
      try {
        const r = await loadMoreMedia(conversationId, kind, last.cursor);
        setItems((cur) => [...cur, ...r.items]);
        setHasMore(r.hasMore);
      } finally {
        busy.current = false;
      }
    });
  }, [conversationId, kind]);

  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasMore) return;
    const io = new IntersectionObserver((e) => e[0]?.isIntersecting && more(), { rootMargin: "600px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasMore, items.length, more]);

  // Arrow keys move through the lightbox.
  useEffect(() => {
    if (open === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") setOpen((i) => (i !== null && i > 0 ? i - 1 : i));
      if (e.key === "ArrowRight") setOpen((i) => (i !== null && i < itemsRef.current.length - 1 ? i + 1 : i));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  useEffect(() => {
    if (open !== null && hasMore && open >= items.length - 3) more();
  }, [open, hasMore, items.length, more]);

  const cur = open !== null ? items[open] : null;

  if (items.length === 0) return <p className="py-16 text-center text-sm text-muted-foreground">No media of this kind in this chat.</p>;

  return (
    <>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
        {items.map((it, i) => (
          <Thumb key={`${it.mediaId}-${it.messageId}`} item={it} onOpen={() => setOpen(i)} />
        ))}
      </div>
      <div ref={sentinel} className="flex h-12 items-center justify-center text-xs text-muted-foreground">
        {pending ? <Loader2Icon className="size-4 animate-spin" /> : !hasMore ? `${items.length} item${items.length === 1 ? "" : "s"}` : null}
      </div>

      <Dialog open={cur !== null} onOpenChange={(o) => !o && setOpen(null)}>
        <DialogContent className="max-w-4xl gap-3">
          <DialogTitle className="sr-only">Media preview</DialogTitle>
          {cur && (
            <>
              <div className="flex min-h-[40vh] items-center justify-center">
                {cur.mime.startsWith("image/") ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/api/media/${cur.mediaId}`} alt="" className="max-h-[70vh] max-w-full rounded-lg object-contain" />
                ) : cur.mime.startsWith("video/") ? (
                  <video key={cur.mediaId} src={`/api/media/${cur.mediaId}`} controls autoPlay className="max-h-[70vh] max-w-full rounded-lg" />
                ) : cur.mime.startsWith("audio/") ? (
                  <audio key={cur.mediaId} src={`/api/media/${cur.mediaId}`} controls autoPlay className="w-full max-w-md" />
                ) : (
                  <a href={`/api/media/${cur.mediaId}`} className="underline">Download file</a>
                )}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-muted-foreground" suppressHydrationWarning>
                  {cur.senderIsMe ? "You" : partner} · {when(cur.sentAtMs)}
                </span>
                <div className="flex items-center gap-1">
                  <Button size="icon-sm" variant="ghost" aria-label="Previous" disabled={open === 0} onClick={() => setOpen((i) => (i ?? 1) - 1)}>
                    <ChevronLeftIcon />
                  </Button>
                  <Button size="icon-sm" variant="ghost" aria-label="Next" disabled={open === items.length - 1} onClick={() => setOpen((i) => (i ?? 0) + 1)}>
                    <ChevronRightIcon />
                  </Button>
                  <Button size="sm" nativeButton={false} render={<Link href={`/chat/${conversationId}?around=${cur.messageId}&back=${encodeURIComponent(`/chat/${conversationId}/media${kind && kind !== "all" ? `?kind=${kind}` : ""}`)}`} />}>
                    Open in chat
                  </Button>
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
