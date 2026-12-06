"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Loader2Icon } from "lucide-react";

export type ThreadRow = { id: string; title: string; scopeLabel: string };

/**
 * Left column of the Ask page. Threads that are researching show a spinner; the list watches them so you can move
 * between threads (or start another question) while answers are being worked out.
 */
export function ThreadList({ threads, currentId, initialRunning }: { threads: ThreadRow[]; currentId?: string; initialRunning: string[] }) {
  const router = useRouter();
  const [running, setRunning] = useState(() => new Set(initialRunning));
  const [seen, setSeen] = useState(initialRunning.join());

  // The page re-rendered with fresh server state (e.g. a new thread was opened): follow it.
  if (seen !== initialRunning.join()) {
    setSeen(initialRunning.join());
    setRunning(new Set(initialRunning));
  }

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let last = running;
    const poll = async () => {
      try {
        const r = await fetch("/api/ask?running=1", { cache: "no-store" });
        if (r.ok && !cancelled) {
          const next = new Set<string>(((await r.json()) as { threads: string[] }).threads);
          const finished = [...last].some((id) => !next.has(id));
          last = next;
          setRunning(next);
          if (finished) router.refresh(); // titles / order
          if (next.size === 0) return;
        }
      } catch {}
      if (!cancelled) timer = setTimeout(poll, 2000);
    };
    if (running.size > 0) timer = setTimeout(poll, 1500);
    const onStart = () => {
      clearTimeout(timer);
      timer = setTimeout(poll, 600);
    };
    window.addEventListener("ask-run-started", onStart);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("ask-run-started", onStart);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running.size > 0, router]);

  return (
    <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
      {threads.map((t) => (
        <li key={t.id}>
          <Link href={`/ask?thread=${t.id}`} className={`block rounded-lg px-3 py-2 text-sm hover:bg-muted ${t.id === currentId ? "bg-muted font-medium" : ""}`}>
            <span className="flex items-center gap-1.5">
              <span className="line-clamp-1 flex-1">{t.title}</span>
              {running.has(t.id) && <Loader2Icon className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-label="Researching" />}
            </span>
            <span className="text-xs text-muted-foreground">{running.has(t.id) ? "Researching…" : t.scopeLabel}</span>
          </Link>
        </li>
      ))}
      {threads.length === 0 && <li className="px-3 py-2 text-sm text-muted-foreground">No questions yet.</li>}
    </ul>
  );
}
