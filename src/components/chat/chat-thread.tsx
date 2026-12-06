"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowDownIcon, ArrowUpIcon, FileQuestionIcon, ImageIcon, Loader2Icon, MicIcon, SmileIcon, SparklesIcon, StarIcon, XIcon } from "lucide-react";
import { loadMore } from "@/app/(app)/chat/[id]/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { ChatMessage, MessageMedia } from "@/server/data/messages";

const GROUP_GAP_MS = 3 * 60 * 1000;
const day = (ms: number) => new Date(ms).toLocaleDateString(undefined, { weekday: "short", year: "numeric", month: "short", day: "numeric" });
const time = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const dayKey = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

const KIND_LABEL: Record<string, string> = { media: "Photo / video", voice: "Voice note", sticker: "Sticker", share: "Shared link", status: "Status", other: "Attachment" };

function KindIcon({ kind }: { kind: string }) {
  if (kind === "voice") return <MicIcon className="size-5" />;
  if (kind === "sticker") return <SmileIcon className="size-5" />;
  if (kind === "media") return <ImageIcon className="size-5" />;
  return <FileQuestionIcon className="size-5" />;
}

function Missing({ kind }: { kind: string }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-dashed border-current/30 px-3 py-2.5 opacity-80">
      <KindIcon kind={kind} />
      <span className="text-sm">{KIND_LABEL[kind] ?? "Attachment"}</span>
      <Badge variant="outline" className="border-current/40 text-current">Missing</Badge>
    </div>
  );
}

// Fixed-size tiles so late-loading media never shifts the scroll position.
function MediaItem({ item, kind }: { item: MessageMedia; kind: string }) {
  if (!item.mediaId || !item.mime) return <Missing kind={kind} />;
  const src = `/api/media/${item.mediaId}`;
  if (item.mime.startsWith("image/"))
    return (
      <a href={src} target="_blank" rel="noreferrer" className="block h-60 w-60 max-w-full overflow-hidden rounded-lg bg-black/10">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={src} alt="" loading="lazy" decoding="async" className="size-full object-cover" />
      </a>
    );
  if (item.mime.startsWith("video/"))
    return <video src={src} controls preload="none" className="h-60 w-60 max-w-full rounded-lg bg-black object-contain" />;
  if (item.mime.startsWith("audio/")) return <audio src={src} controls preload="none" className="h-10 w-64 max-w-full" />;
  return (
    <a href={src} className="text-sm underline">
      Download attachment
    </a>
  );
}

type RowProps = { m: ChatMessage; first: boolean; partner: string; selected: boolean; highlighted: boolean; selecting: boolean; onToggle: (id: number, shift: boolean) => void };

const Row = memo(function Row({ m, first, partner, selected, highlighted, selecting, onToggle }: RowProps) {
  const mediaKind = m.kind !== "text" && m.kind !== "share";
  return (
    <li id={`m-${m.id}`} className={`group flex items-start gap-2 ${m.senderIsMe ? "flex-row-reverse" : ""} ${first ? "mt-3" : "mt-0.5"}`}>
      <Checkbox
        className={`mt-2.5 shrink-0 transition-opacity ${selecting ? "opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"}`}
        checked={selected}
        onClick={(e) => onToggle(m.id, e.shiftKey)}
        aria-label="Select message"
      />
      <div
        className={`min-w-0 max-w-[min(75%,40rem)] rounded-2xl px-3.5 py-2 transition-shadow ${m.senderIsMe ? "bg-primary text-primary-foreground" : "bg-background"} ${
          highlighted ? "ring-2 ring-yellow-400" : ""
        } ${selected ? "outline outline-2 outline-ring" : ""}`}
      >
        {first && (
          <div className={`mb-0.5 flex items-center gap-1.5 text-[11px] ${m.senderIsMe ? "text-primary-foreground/70" : "text-muted-foreground"}`}>
            <span className="font-medium">{m.senderIsMe ? "You" : partner}</span>
            <span suppressHydrationWarning>{time(m.sentAtMs)}</span>
          </div>
        )}
        <div className="space-y-2">
          {mediaKind && (m.media.length > 0 ? m.media.map((x) => <MediaItem key={x.snapMediaId} item={x} kind={m.kind} />) : <Missing kind={m.kind} />)}
          {m.body && <p className="whitespace-pre-wrap break-words text-sm">{m.body}</p>}
          {!m.body && !mediaKind && <p className="text-sm italic opacity-70">(empty)</p>}
        </div>
        <div className="flex items-center justify-end gap-1.5 text-[10px] opacity-0 transition-opacity group-hover:opacity-60" suppressHydrationWarning>
          {m.isSaved && <StarIcon className="size-3" aria-label="Saved in chat" />}
          {!first && time(m.sentAtMs)}
        </div>
      </div>
    </li>
  );
});

export function ChatThread({
  conversationId,
  initial,
  highlightId,
  startAtTop,
  partner,
}: {
  conversationId: string;
  initial: { messages: ChatMessage[]; hasOlder: boolean; hasNewer: boolean };
  highlightId?: number;
  /** Opened with "Oldest": start scrolled to the first message. */
  startAtTop?: boolean;
  partner: string;
}) {
  const [messages, setMessages] = useState(initial.messages);
  const [hasOlder, setHasOlder] = useState(initial.hasOlder);
  const [hasNewer, setHasNewer] = useState(initial.hasNewer);
  const [loading, setLoading] = useState<"older" | "newer" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [nearBottom, setNearBottom] = useState(!startAtTop);
  const [nearTop, setNearTop] = useState(!!startAtTop);
  const [highlight, setHighlight] = useState(highlightId);
  const [selected, setSelected] = useState<Set<number>>(new Set());

  const scroller = useRef<HTMLDivElement>(null);
  const topSentinel = useRef<HTMLDivElement>(null);
  const bottomSentinel = useRef<HTMLDivElement>(null);
  const restore = useRef<{ height: number; top: number } | null>(null);
  const busy = useRef(false);
  const lastPicked = useRef<number | null>(null);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
  });

  // Initial position: the searched message, the first message ("Oldest"), otherwise the newest message.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const target = highlightId ? el.querySelector<HTMLElement>(`#m-${highlightId}`) : null;
    if (target) target.scrollIntoView({ block: "center" });
    else el.scrollTop = startAtTop ? 0 : el.scrollHeight;
    setReady(true);
  }, [highlightId, startAtTop]);

  useEffect(() => {
    if (!highlightId) return;
    const t = setTimeout(() => setHighlight(undefined), 2500);
    return () => clearTimeout(t);
  }, [highlightId]);

  // After older messages are prepended, keep what the user was looking at in place.
  useLayoutEffect(() => {
    const el = scroller.current;
    const r = restore.current;
    if (el && r) {
      el.scrollTop = el.scrollHeight - r.height + r.top;
      restore.current = null;
    }
  }, [messages]);

  const fetchMore = useCallback(
    async (dir: "older" | "newer") => {
      const list = messagesRef.current;
      const edge = dir === "older" ? list[0] : list[list.length - 1];
      if (!edge || busy.current) return;
      busy.current = true;
      setLoading(dir);
      setError(null);
      try {
        const res = await loadMore(conversationId, dir, edge.sentAtMs, edge.id);
        const el = scroller.current;
        if (dir === "older") {
          if (el) restore.current = { height: el.scrollHeight, top: el.scrollTop };
          setMessages((cur) => [...res.messages, ...cur]);
          setHasOlder(res.hasMore);
        } else {
          setMessages((cur) => [...cur, ...res.messages]);
          setHasNewer(res.hasMore);
        }
      } catch {
        setError("Couldn't load messages. Scroll again to retry.");
      } finally {
        busy.current = false;
        setLoading(null);
      }
    },
    [conversationId],
  );

  // Sentinels near either edge trigger loading. Re-created after each load so a still-visible sentinel keeps loading.
  useEffect(() => {
    const root = scroller.current;
    if (!ready || !root) return;
    const watch = (el: HTMLElement | null, dir: "older" | "newer", active: boolean) => {
      if (!el || !active) return undefined;
      const io = new IntersectionObserver((e) => e[0]?.isIntersecting && fetchMore(dir), { root, rootMargin: "800px 0px" });
      io.observe(el);
      return io;
    };
    const a = watch(topSentinel.current, "older", hasOlder && !error);
    const b = watch(bottomSentinel.current, "newer", hasNewer && !error);
    return () => {
      a?.disconnect();
      b?.disconnect();
    };
  }, [ready, hasOlder, hasNewer, messages.length, fetchMore, error]);

  const onScroll = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 300;
    setNearBottom((v) => (v === near ? v : near));
    const top = el.scrollTop < 300;
    setNearTop((v) => (v === top ? v : top));
  }, []);

  const onToggle = useCallback((id: number, shift: boolean) => {
    setSelected((cur) => {
      const n = new Set(cur);
      const list = messagesRef.current;
      if (shift && lastPicked.current !== null) {
        const a = list.findIndex((m) => m.id === lastPicked.current);
        const b = list.findIndex((m) => m.id === id);
        if (a >= 0 && b >= 0) for (const m of list.slice(Math.min(a, b), Math.max(a, b) + 1)) n.add(m.id);
      } else if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
    lastPicked.current = id;
  }, []);

  const selecting = selected.size > 0;
  const showJump = hasNewer || !nearBottom;
  const showOldest = hasOlder || !nearTop;

  return (
    <div className="relative min-h-0 flex-1">
      <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto px-4 py-4 [overflow-anchor:none]">
        <div ref={topSentinel} className="h-px" />
        <div className="py-2 text-center text-xs text-muted-foreground">
          {loading === "older" ? (
            <Loader2Icon className="mx-auto size-4 animate-spin" />
          ) : hasOlder ? (
            error ? (
              <Button size="sm" variant="outline" onClick={() => fetchMore("older")}>Retry</Button>
            ) : null
          ) : (
            "Start of conversation"
          )}
        </div>
        <ol>
          {messages.map((m, i) => {
            const prev = messages[i - 1];
            const newDay = !prev || dayKey(prev.sentAtMs) !== dayKey(m.sentAtMs);
            const first = newDay || prev.senderIsMe !== m.senderIsMe || m.sentAtMs - prev.sentAtMs > GROUP_GAP_MS;
            return (
              <FragmentRow key={m.id} newDay={newDay} ms={m.sentAtMs}>
                <Row m={m} first={first} partner={partner} selected={selected.has(m.id)} highlighted={highlight === m.id} selecting={selecting} onToggle={onToggle} />
              </FragmentRow>
            );
          })}
        </ol>
        <div className="py-2 text-center text-xs text-muted-foreground">
          {loading === "newer" ? <Loader2Icon className="mx-auto size-4 animate-spin" /> : hasNewer && error ? <Button size="sm" variant="outline" onClick={() => fetchMore("newer")}>Retry</Button> : null}
        </div>
        <div ref={bottomSentinel} className="h-px" />
      </div>

      {showOldest && !selecting && (
        <div className="absolute top-4 right-6">
          {hasOlder ? (
            <Button nativeButton={false} size="sm" variant="secondary" className="shadow-md" render={<Link href={`/chat/${conversationId}?start=1`} />}>
              <ArrowUpIcon /> Jump to oldest
            </Button>
          ) : (
            <Button size="sm" variant="secondary" className="shadow-md" onClick={() => scroller.current?.scrollTo({ top: 0, behavior: "smooth" })}>
              <ArrowUpIcon /> Oldest
            </Button>
          )}
        </div>
      )}

      {showJump && !selecting && (
        <div className="absolute bottom-4 right-6">
          {hasNewer ? (
            <Button nativeButton={false} size="sm" className="shadow-md" render={<Link href={`/chat/${conversationId}`} />}>
              <ArrowDownIcon /> Jump to latest
            </Button>
          ) : (
            <Button size="sm" className="shadow-md" onClick={() => scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" })}>
              <ArrowDownIcon /> Latest
            </Button>
          )}
        </div>
      )}

      {selecting && (
        <div className="absolute inset-x-0 bottom-4 z-20 mx-auto flex w-fit items-center gap-3 rounded-full border bg-background px-4 py-2 shadow-lg">
          <span className="text-sm">{selected.size} selected</span>
          <Button nativeButton={false} size="sm" render={<Link href={`/ask?scope=selection&chat=${conversationId}&messages=${[...selected].sort((a, b) => a - b).slice(0, 500).join(",")}`} />}>
            <SparklesIcon /> Explain / Ask
          </Button>
          <Button size="icon-sm" variant="ghost" onClick={() => setSelected(new Set())} aria-label="Clear selection">
            <XIcon />
          </Button>
        </div>
      )}
    </div>
  );
}

/** Renders a sticky day chip before the first message of each day. */
function FragmentRow({ newDay, ms, children }: { newDay: boolean; ms: number; children: React.ReactNode }) {
  return (
    <>
      {newDay && (
        <li className="sticky top-1 z-10 my-3 flex justify-center">
          <span className="rounded-full bg-background/90 px-3 py-0.5 text-xs text-muted-foreground shadow-sm backdrop-blur" suppressHydrationWarning>
            {day(ms)}
          </span>
        </li>
      )}
      {children}
    </>
  );
}
