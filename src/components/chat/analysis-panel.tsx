"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import { SparklesIcon } from "lucide-react";
import { getAnalysisView, runAnalysisAction, type AnalysisView } from "@/app/(app)/chat/[id]/analysis-actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";

const n = (x: number) => x.toLocaleString();
const tok = (x: number) => (x >= 1_000_000 ? `${(x / 1_000_000).toFixed(1)}M` : x >= 1000 ? `${Math.round(x / 1000)}k` : String(x));

export function AnalysisPanel({ conversationId }: { conversationId: string }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<AnalysisView | null>(null);
  const [confirm, setConfirm] = useState<"index" | "full" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const refresh = useCallback(async () => {
    try {
      setView(await getAnalysisView(conversationId));
    } catch {
      setError("Couldn't load the analysis status");
    }
  }, [conversationId]);

  const running = view?.status.status === "queued" || view?.status.status === "running";
  useEffect(() => {
    if (!open) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads the status when the dialog opens
    void refresh();
    const t = setInterval(refresh, running ? 1500 : 6000);
    return () => clearInterval(t);
  }, [open, running, refresh]);

  const s = view?.status;
  const e = view?.estimate;
  const p = s?.progress;
  const pct = p && p.total > 0 ? Math.round((p.done / p.total) * 100) : null;
  const upToDate = s && s.status === "completed" && s.pendingMessages === 0;

  function go(depth: "index" | "full") {
    start(async () => {
      setError(null);
      const r = await runAnalysisAction(conversationId, depth);
      if (r.error) setError(r.error);
      else {
        setConfirm(null);
        await refresh();
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setConfirm(null); }}>
      <DialogTrigger render={<Button variant="outline" />}>
        <SparklesIcon /> Analysis
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Analysis</DialogTitle>
          <DialogDescription>Index this chat for meaning-based search, and optionally extract events, people and a summary.</DialogDescription>
        </DialogHeader>

        {!view ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <div className="space-y-4 text-sm">
            <dl className="grid grid-cols-3 gap-2 rounded-lg border p-3 text-center">
              <div><dt className="text-xs text-muted-foreground">Passages</dt><dd className="font-medium tabular-nums">{n(s!.embedded)}<span className="text-muted-foreground">/{n(s!.windows)}</span></dd></div>
              <div><dt className="text-xs text-muted-foreground">Events</dt><dd className="font-medium tabular-nums">{n(s!.events)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Entities</dt><dd className="font-medium tabular-nums">{n(s!.entities)}</dd></div>
            </dl>

            {running && (
              <div className="space-y-2">
                <p>{p?.label ?? (s!.status === "queued" ? "Waiting for the worker…" : "Working…")}{pct !== null && ` (${pct}%)`}</p>
                <Progress value={pct ?? null} />
                <p className="text-xs text-muted-foreground">You can close this; it keeps running in the background.</p>
              </div>
            )}

            {s!.status === "failed" && s!.error && <p className="rounded-lg border border-destructive/40 p-3 text-destructive">{s!.error}</p>}
            {upToDate && <p className="text-muted-foreground">Up to date{s!.depth === "full" ? " (full analysis)" : " (search index)"}. New messages from later imports will be picked up next time.</p>}

            {!running && !confirm && (
              <div className="space-y-2">
                <p className="text-muted-foreground">
                  {s!.pendingMessages > 0 ? `${n(s!.pendingMessages)} messages not yet processed.` : "No new messages to process."}
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button variant="outline" onClick={() => setConfirm("index")} disabled={pending}>Index for search</Button>
                  <Button onClick={() => setConfirm("full")} disabled={pending}>Full analysis</Button>
                </div>
              </div>
            )}

            {!running && confirm && e && (
              <div className="space-y-3 rounded-lg border border-yellow-400/60 bg-yellow-50 p-3 dark:bg-yellow-950/20">
                <p className="font-medium">This sends the text of this chat to {confirm === "full" ? `${e.llmProvider} and OpenAI` : "OpenAI"}.</p>
                <ul className="list-disc space-y-0.5 pl-5 text-muted-foreground">
                  <li>Embeddings ({e.embedModel}): about {tok(e.embedTokens)} tokens</li>
                  {confirm === "full" && (
                    <li>
                      Analysis ({e.llmModel ?? "no model set"}): about {tok(e.extractInputTokens)} tokens in, {tok(e.extractOutputTokens)} out
                    </li>
                  )}
                </ul>
                <p className="text-xs text-muted-foreground">Rough estimate. It uses your key (or the shared one if you’re allowed) and shows up under Settings → Usage.</p>
                <div className="flex gap-2">
                  <Button onClick={() => go(confirm)} disabled={pending}>{pending ? "Starting…" : "Send and start"}</Button>
                  <Button variant="ghost" onClick={() => setConfirm(null)} disabled={pending}>Cancel</Button>
                </div>
              </div>
            )}
            {error && <p className="text-destructive">{error}</p>}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
