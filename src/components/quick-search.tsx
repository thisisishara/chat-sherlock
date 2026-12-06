"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { CornerDownLeftIcon, SearchIcon } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { quickSearch, type QuickResult } from "@/app/(app)/quick-search-action";
import { highlight } from "@/server/search/highlight";
import { cn } from "@/lib/utils";

const CHAT = /^\/chat\/([0-9a-f-]{36})(?:\/|$)/;

/** ⌘K / Ctrl+K search palette. Word search as you type; Enter on a result opens the chat at that message. */
export function QuickSearch() {
  const router = useRouter();
  const pathname = usePathname();
  const chatId = CHAT.exec(pathname)?.[1];
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [thisChatOnly, setThisChatOnly] = useState(true);
  const [res, setRes] = useState<QuickResult | null>(null);
  const [sel, setSel] = useState(0);
  const [pending, start] = useTransition();
  const seq = useRef(0);
  const scoped = !!chatId && thisChatOnly;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    const onOpen = () => setOpen(true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("open-quick-search", onOpen);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("open-quick-search", onOpen);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const text = q.trim();
    if (!text) return;
    const mine = ++seq.current;
    const t = setTimeout(() => {
      start(async () => {
        const r = await quickSearch(text, scoped ? chatId : undefined).catch(() => null);
        if (mine === seq.current && r) {
          setRes(r);
          setSel(0);
        }
      });
    }, 180);
    return () => clearTimeout(t);
  }, [q, open, scoped, chatId]);

  const full = useCallback(() => {
    const u = new URLSearchParams({ q: q.trim() });
    if (scoped && chatId) u.set("chat", chatId);
    setOpen(false);
    router.push(`/search?${u}`);
  }, [q, scoped, chatId, router]);

  const hits = q.trim() ? (res?.hits ?? []) : [];
  const go = (i: number) => {
    const h = hits[i];
    if (!h) return full();
    setOpen(false);
    router.push(`/chat/${h.conversationId}?around=${h.id}&back=${encodeURIComponent(window.location.pathname + window.location.search)}`);
  };
  const terms = q.toLowerCase().split(/\s+/).filter((t) => t && !t.startsWith("-")).map((t) => t.replace(/"/g, ""));

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm text-muted-foreground hover:bg-muted/60"
      >
        <SearchIcon className="size-4" />
        <span className="flex-1 text-left">Search</span>
        <kbd className="rounded border px-1 text-[10px]">⌘K</kbd>
      </button>
      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) {
            setQ("");
            setRes(null);
          }
        }}
      >
        <DialogContent showCloseButton={false} className="top-[20%] translate-y-0 gap-0 p-0 sm:max-w-2xl">
          <DialogTitle className="sr-only">Search messages</DialogTitle>
          <DialogDescription className="sr-only">Type to search your messages. Use the arrow keys and Enter to open a result.</DialogDescription>
          <div className="flex items-center gap-2 border-b px-4">
            <SearchIcon className="size-4 text-muted-foreground" />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSel((s) => Math.min(s + 1, Math.max(hits.length - 1, 0)));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSel((s) => Math.max(s - 1, 0));
                } else if (e.key === "Enter" && q.trim()) {
                  e.preventDefault();
                  if (e.metaKey || e.ctrlKey) full();
                  else go(sel);
                }
              }}
              placeholder={scoped ? "Search this chat…" : "Search all chats…"}
              className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
            />
            {chatId && (
              <button
                type="button"
                onClick={() => setThisChatOnly((v) => !v)}
                className={cn("rounded-md border px-2 py-0.5 text-xs", scoped ? "bg-muted font-medium" : "text-muted-foreground")}
              >
                {scoped ? "This chat" : "All chats"}
              </button>
            )}
            <kbd className="rounded border px-1 text-[10px] text-muted-foreground">esc</kbd>
          </div>

          <div className="max-h-[50vh] overflow-y-auto p-2">
            {!q.trim() && <p className="px-3 py-6 text-center text-sm text-muted-foreground">Type to search. Use “quotes” for a phrase and -word to exclude.</p>}
            {q.trim() && hits.length === 0 && !pending && res && <p className="px-3 py-6 text-center text-sm text-muted-foreground">No messages match.</p>}
            <ul>
              {hits.map((h, i) => (
                <li key={h.id}>
                  <button
                    type="button"
                    onMouseMove={() => setSel(i)}
                    onClick={() => go(i)}
                    className={cn("block w-full space-y-0.5 rounded-lg px-3 py-2 text-left", i === sel && "bg-muted")}
                  >
                    <div className="flex gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{h.conversationName}</span>
                      <span suppressHydrationWarning>{new Date(h.sentAtMs).toISOString().slice(0, 10)}</span>
                      <span>{h.senderIsMe ? "You" : h.conversationName}</span>
                    </div>
                    <p className="line-clamp-2 break-words text-sm">
                      {highlight(h.body, terms).map((s, k) => (s.hit ? <mark key={k} className="rounded bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-500/40">{s.text}</mark> : <span key={k}>{s.text}</span>))}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex items-center justify-between border-t px-4 py-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1"><CornerDownLeftIcon className="size-3" /> open · ↑↓ move</span>
            <button type="button" onClick={full} disabled={!q.trim()} className="hover:underline disabled:opacity-50">
              {res && q.trim() && res.total !== null && res.total > hits.length ? `See all ${res.capped ? "10,000+" : res.total.toLocaleString()} · ` : ""}
              Filters &amp; meaning search ⌘↵
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
