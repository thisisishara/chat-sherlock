"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon, ChevronRightIcon, Loader2Icon, RotateCcwIcon, SendIcon, SquareIcon, XIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import type { AskEvent, AskMessage, Scope, Source } from "@/server/ask/types";
import { Markdown } from "./markdown";

type Convo = { id: string; name: string };
type Kind = Scope["kind"];
type LiveItem =
  | { id: string; type: "note"; text: string }
  | { id: string; type: "step"; tool: string; args: string; state: "running" | "done" | "failed"; headline?: string };
type Notice = { tone: "error" | "info"; text: string };

const KIND_LABEL: Record<Source["kind"], string> = { window: "Passage", message: "Messages", event: "Event", selection: "Selection", summary: "Summary", dossier: "Chat summary" };
const day = (ms: number | null) => (ms ? new Date(ms).toISOString().slice(0, 10) : null);
const TOOL_LABEL: Record<string, string> = {
  search_messages: "Searching messages",
  search_meaning: "Searching by meaning",
  read_messages: "Reading messages",
  count_messages: "Counting",
  conversation_overview: "Looking at the chat",
  list_conversations: "Listing chats",
  find_full_names: "Looking for full names",
  get_events: "Checking events",
  get_entities: "Checking people & places",
  summarize_period: "Summarising a period",
  run_sql: "Querying the chats",
};
const toolLabel = (t: string) => TOOL_LABEL[t] ?? t;

type Stored = AskMessage["steps"][number];

/** The trail of what the assistant did, shown live and (collapsed) under finished answers. */
function Trail({ items }: { items: LiveItem[] }) {
  return (
    <ol className="space-y-1.5">
      {items.map((it) =>
        it.type === "note" ? (
          <li key={it.id} className="pl-6 text-[13px] text-foreground/80">{it.text}</li>
        ) : (
          <li key={it.id} className="flex items-start gap-2 text-xs">
            <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
              {it.state === "running" ? <Loader2Icon className="size-3.5 animate-spin text-muted-foreground" /> : it.state === "done" ? <CheckIcon className="size-3.5 text-emerald-600" /> : <XIcon className="size-3.5 text-destructive" />}
            </span>
            <span className="min-w-0">
              <span className="font-medium">{toolLabel(it.tool)}</span>
              {it.args && <span className="break-words text-muted-foreground"> · {it.args}</span>}
              {it.headline && <span className={`block ${it.state === "failed" ? "text-destructive" : "text-muted-foreground"}`}>{it.headline}</span>}
            </span>
          </li>
        ),
      )}
    </ol>
  );
}

/** While researching: only the latest few actions, earlier ones folded into a count (expandable). */
function LiveTrail({ items }: { items: LiveItem[] }) {
  const [all, setAll] = useState(false);
  const KEEP = 4;
  const hidden = all ? 0 : Math.max(0, items.length - KEEP);
  const shown = hidden ? items.slice(-KEEP) : items;
  const done = items.slice(0, items.length - shown.length).filter((i) => i.type === "step").length;
  return (
    <div className="space-y-1.5">
      {hidden > 0 && (
        <button type="button" onClick={() => setAll(true)} className="text-xs text-muted-foreground hover:underline">
          <CheckIcon className="mr-1 inline size-3.5 text-emerald-600" />{done} earlier step{done === 1 ? "" : "s"} · show
        </button>
      )}
      {all && items.length > KEEP && (
        <button type="button" onClick={() => setAll(false)} className="block text-xs text-muted-foreground hover:underline">Show fewer</button>
      )}
      <div className={all ? "max-h-72 overflow-y-auto pr-1" : ""}><Trail items={shown} /></div>
    </div>
  );
}

const fromStored = (steps: Stored[]): LiveItem[] =>
  steps.map((s, i): LiveItem => (s.tool === "note" ? { id: `s${i}`, type: "note", text: s.headline } : { id: `s${i}`, type: "step", tool: s.tool, args: s.args, state: s.ok ? "done" : "failed", headline: s.headline }));

/** One-line view of a source: the cited line without its marker and timestamp. */
function snippet(text: string) {
  const lines = text.split("\n");
  const l = lines.find((x) => x.startsWith("▶")) ?? lines[0] ?? "";
  return l.replace(/^▶\s*/, "").replace(/^\[[^\]]*\]\s*/, "");
}

function AssistantMessage({ m, threadId }: { m: AskMessage; threadId?: string }) {
  const [panel, setPanel] = useState<"steps" | "sources" | null>(null);
  const [active, setActive] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<number | null>(null);
  const rowRef = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    if (active !== null) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [active, panel]);

  const cite = (n: number, key: string): ReactNode =>
    m.sources.some((s) => s.n === n) ? (
      <button
        key={key}
        type="button"
        onClick={() => { setPanel("sources"); setActive(n); setExpanded(n); }}
        className="mx-0.5 rounded bg-muted px-1 text-xs font-medium text-foreground hover:bg-accent"
      >
        {n}
      </button>
    ) : (
      `[${n}]`
    );
  const trail = fromStored(m.steps ?? []);
  const nSteps = trail.filter((t) => t.type === "step").length;
  const back = threadId ? `&back=${encodeURIComponent(`/ask?thread=${threadId}`)}` : "";
  const toggle = (which: "steps" | "sources") => setPanel((p) => (p === which ? null : which));
  const pill = (which: "steps" | "sources") =>
    `inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs transition-colors ${panel === which ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted"}`;

  return (
    <div className="max-w-3xl space-y-2">
      <div className="rounded-2xl bg-background px-4 py-3 shadow-sm">
        <Markdown text={m.content} cite={cite} />
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span>{m.provider} · {m.model}</span>
          <Badge variant="outline" className="h-4 text-[10px]">{m.keySource === "own" ? "your key" : "shared key"}</Badge>
        </div>
      </div>
      {(nSteps > 0 || m.sources.length > 0) && (
        <div className="flex flex-wrap gap-2 px-1">
          {m.sources.length > 0 && (
            <button type="button" className={pill("sources")} aria-expanded={panel === "sources"} onClick={() => toggle("sources")}>
              <ChevronRightIcon className={`size-3 transition-transform ${panel === "sources" ? "rotate-90" : ""}`} /> Sources · {m.sources.length}
            </button>
          )}
          {nSteps > 0 && (
            <button type="button" className={pill("steps")} aria-expanded={panel === "steps"} onClick={() => toggle("steps")}>
              <ChevronRightIcon className={`size-3 transition-transform ${panel === "steps" ? "rotate-90" : ""}`} /> How I found this · {nSteps}
            </button>
          )}
        </div>
      )}
      {panel === "steps" && (
        <div className="max-h-72 overflow-y-auto rounded-xl border bg-background p-3"><Trail items={trail} /></div>
      )}
      {panel === "sources" && (
        <ul className="max-h-72 divide-y overflow-y-auto rounded-xl border bg-background text-xs">
          {m.sources.map((s) => {
            const open = expanded === s.n;
            return (
              <li key={s.n} ref={active === s.n ? rowRef : undefined} className={`px-3 py-1.5 ${active === s.n ? "bg-muted/60" : ""}`}>
                <div className="flex items-center gap-2">
                  <button type="button" className="flex min-w-0 flex-1 items-baseline gap-2 text-left" aria-expanded={open} onClick={() => { setExpanded(open ? null : s.n); setActive(s.n); }}>
                    <span className="shrink-0 font-medium">{s.n}</span>
                    <span className="shrink-0 text-muted-foreground">{day(s.startMs)}</span>
                    <span className="shrink-0 font-medium">{s.conversationName}</span>
                    {!open && <span className="min-w-0 truncate text-muted-foreground">{snippet(s.text)}</span>}
                  </button>
                  {s.messageId && (
                    <Link href={`/chat/${s.conversationId}?around=${s.messageId}${back}`} className="shrink-0 font-medium text-foreground underline underline-offset-2">Open</Link>
                  )}
                </div>
                {open && (
                  <p className="mt-1 whitespace-pre-line pl-4 text-muted-foreground">
                    <span className="text-[10px] uppercase tracking-wide">{KIND_LABEL[s.kind]}{s.endMs && day(s.endMs) !== day(s.startMs) ? ` · ${day(s.startMs)} → ${day(s.endMs)}` : ""}</span>
                    {"\n"}{s.text}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Composer({
  conversations,
  initialScope,
  modelLabel,
  running,
  stopping,
  fixed,
  onSend,
  onStop,
}: {
  conversations: Convo[];
  initialScope: Scope;
  modelLabel: string | null;
  running: boolean;
  stopping: boolean;
  /** An existing thread keeps the scope it started with, so the pickers are only for new questions. */
  fixed: boolean;
  onSend: (question: string, scope: Scope) => void;
  onStop: () => void;
}) {
  const [kind, setKind] = useState<Kind>(initialScope.kind);
  const [chat, setChat] = useState(("conversationId" in initialScope && initialScope.conversationId) || conversations[0]?.id || "");
  const [periodChat, setPeriodChat] = useState(initialScope.kind === "period" ? (initialScope.conversationId ?? "") : "");
  const [from, setFrom] = useState(initialScope.kind === "period" ? initialScope.from : () => `${new Date().toISOString().slice(0, 8)}01`);
  const [to, setTo] = useState(initialScope.kind === "period" ? initialScope.to : () => new Date().toISOString().slice(0, 10));
  const [question, setQuestion] = useState("");
  const selection = initialScope.kind === "selection" ? initialScope : null;

  const scope: Scope =
    kind === "all" ? { kind: "all" }
    : kind === "chat" ? { kind: "chat", conversationId: chat }
    : kind === "selection" && selection ? selection
    : { kind: "period", conversationId: periodChat || null, from, to };
  const chatName = (id: string) => conversations.find((c) => c.id === id)?.name ?? "this chat";

  function submit() {
    const q = question.trim();
    if (!q || running) return;
    setQuestion("");
    onSend(q, scope);
  }

  return (
    <div className="space-y-2 border-t bg-background p-4">
      {!fixed && <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Ask about</span>
        <NativeSelect value={kind} onChange={(e) => setKind(e.target.value as Kind)} aria-label="Scope">
          <option value="all">All chats</option>
          <option value="chat">One chat</option>
          {selection && <option value="selection">{selection.messageIds.length} selected messages</option>}
          <option value="period">A period</option>
        </NativeSelect>
        {kind === "chat" && (
          <NativeSelect className="max-w-56" value={chat} onChange={(e) => setChat(e.target.value)} aria-label="Chat">
            {conversations.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </NativeSelect>
        )}
        {kind === "selection" && selection && <span className="text-muted-foreground">in {chatName(selection.conversationId)}</span>}
        {kind === "period" && (
          <>
            <NativeSelect className="max-w-56" value={periodChat} onChange={(e) => setPeriodChat(e.target.value)} aria-label="Chat">
              <option value="">All chats</option>
              {conversations.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </NativeSelect>
            <Input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} className="h-8 w-40" aria-label="From" />
            <span className="text-muted-foreground">to</span>
            <Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} className="h-8 w-40" aria-label="To" />
          </>
        )}
      </div>}
      <div className="flex items-end gap-2">
        <Textarea
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder={running ? "Researching… you can switch to other chats meanwhile" : fixed ? "Ask a follow-up…" : kind === "selection" ? "What would you like explained?" : "Ask a question…"}
          rows={2}
          maxLength={2000}
          className="max-h-40 min-h-0 flex-1 resize-none"
        />
        {running ? (
          <Button variant="outline" onClick={onStop} disabled={stopping}><SquareIcon className="fill-current" /> {stopping ? "Stopping…" : "Stop"}</Button>
        ) : (
          <Button onClick={submit} disabled={!question.trim()}><SendIcon /> Ask</Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        The assistant looks things up in your chats; the messages it reads (and your question) are sent to {modelLabel ?? "your language model"}. Nothing is sent until you press Ask.
      </p>
    </div>
  );
}

type RunView = { id: string; status: "running" | "done" | "error" | "stopped"; events: AskEvent[]; error: string | null };

/** Progress events -> the list shown while researching. */
function reduce(events: AskEvent[]): LiveItem[] {
  const items: LiveItem[] = [];
  events.forEach((e, i) => {
    if (e.type === "note") items.push({ id: `n${i}`, type: "note", text: e.text });
    else if (e.state === "running") {
      if (!items.some((x) => x.id === e.id)) items.push({ id: e.id, type: "step", tool: e.tool, args: e.args, state: "running" });
    } else {
      const it = items.find((x) => x.id === e.id);
      if (it && it.type === "step") {
        it.state = e.ok ? "done" : "failed";
        it.headline = e.headline;
      }
    }
  });
  return items;
}

/**
 * The conversation of one thread. Answers are researched on the server in the background; this view only watches
 * (polling), so leaving for another thread or page never interrupts a run, and coming back picks it up again.
 * The page keys this component by thread, so each thread gets a fresh instance.
 */
export function AskConversation({
  threadId: threadIdProp,
  initialMessages,
  initialRun,
  conversations,
  initialScope,
  modelLabel,
}: {
  threadId?: string;
  initialMessages: AskMessage[];
  initialRun: RunView | null;
  conversations: Convo[];
  initialScope: Scope;
  modelLabel: string | null;
}) {
  const router = useRouter();
  const [messages, setMessages] = useState(initialMessages);
  const [threadId, setThreadId] = useState(threadIdProp);
  const [live, setLive] = useState<{ items: LiveItem[]; startedAt: number } | null>(() =>
    initialRun?.status === "running" ? { items: reduce(initialRun.events), startedAt: Date.now() } : null,
  );
  const [elapsed, setElapsed] = useState(0);
  const [stopping, setStopping] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(() => {
    // A run that failed or was stopped and left the question unanswered.
    const last = initialMessages[initialMessages.length - 1];
    if (!initialRun || last?.role !== "user") return null;
    if (initialRun.status === "error") return { tone: "error", text: initialRun.error ?? "Something went wrong." };
    if (initialRun.status === "stopped") return { tone: "info", text: "Stopped." };
    return null;
  });
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const running = live !== null;

  useEffect(() => {
    if (!running) return;
    const t0 = Date.now();
    const id = setInterval(() => setElapsed(Math.round((Date.now() - t0) / 1000)), 1000);
    return () => clearInterval(id);
  }, [running]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight });
  }, [messages, live, notice]);

  // Watch the run while it is researching.
  useEffect(() => {
    if (!running || !threadId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      let next = 2000;
      try {
        const res = await fetch(`/api/ask?thread=${threadId}`, { cache: "no-store" });
        if (cancelled) return;
        if (res.status === 401) {
          setLive(null);
          setNotice({ tone: "error", text: "You were signed out. Reload the page and sign in again." });
          return;
        }
        if (res.ok) {
          const { run, message } = (await res.json()) as { run: RunView | null; message: AskMessage | null };
          if (cancelled) return;
          if (run?.status === "running") {
            setLive((l) => l && { ...l, items: reduce(run.events) });
            next = 800;
          } else {
            setLive(null);
            setStopping(false);
            if (run?.status === "done" && message) setMessages((m) => (m.some((x) => x.id === message.id) ? m : [...m, message]));
            else if (run?.status === "stopped") setNotice({ tone: "info", text: "Stopped." });
            else setNotice({ tone: "error", text: run?.error ?? "The answer was lost. Ask again." });
            return;
          }
        }
      } catch {
        // Network blip: keep watching.
      }
      if (!cancelled) timer = setTimeout(tick, next);
    };
    timer = setTimeout(tick, 400);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [running, threadId]);

  async function send(question: string, scope: Scope) {
    stick.current = true;
    setNotice(null);
    setElapsed(0);
    const tempId = -Date.now();
    setMessages((m) => [...m, { id: tempId, role: "user", content: question, scope, sources: [], steps: [], provider: null, model: null, keySource: null, createdAt: new Date() }]);
    setLive({ items: [], startedAt: Date.now() });
    const fail = (text: string) => {
      setMessages((m) => m.filter((x) => x.id !== tempId));
      setLive(null);
      setNotice({ tone: "error", text });
    };
    try {
      const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ threadId, scope, question }) });
      if (res.status === 401) return fail("You were signed out. Reload the page and sign in again.");
      const body = (await res.json().catch(() => ({}))) as { threadId?: string; error?: string };
      if (!res.ok || !body.threadId) return fail(body.error ?? "The request failed. Try again.");
      window.dispatchEvent(new Event("ask-run-started"));
      if (!threadId) {
        // New thread: open it. The page re-renders keyed by thread and picks the run up from the server.
        setThreadId(body.threadId);
        router.replace(`/ask?thread=${body.threadId}`);
      }
    } catch {
      fail("Couldn't reach the server. Try again.");
    }
  }

  async function retry() {
    if (!threadId || running) return;
    stick.current = true;
    setNotice(null);
    setElapsed(0);
    setLive({ items: [], startedAt: Date.now() });
    try {
      const res = await fetch("/api/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ threadId, retry: true }) });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setLive(null);
        setNotice({ tone: "error", text: res.status === 401 ? "You were signed out. Reload the page and sign in again." : (body.error ?? "The request failed. Try again.") });
        return;
      }
      window.dispatchEvent(new Event("ask-run-started"));
    } catch {
      setLive(null);
      setNotice({ tone: "error", text: "Couldn't reach the server. Try again." });
    }
  }

  async function stop() {
    if (!threadId) return;
    setStopping(true);
    await fetch("/api/ask/stop", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ threadId }) }).catch(() => {});
  }

  const lastStep = live?.items.findLast((i) => i.type === "step" && i.state === "running");
  const status = stopping ? "Stopping" : lastStep && lastStep.type === "step" ? toolLabel(lastStep.tool) : "Thinking";

  return (
    <>
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
        className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-6"
      >
        {messages.length === 0 && !live && (
          <div className="mx-auto max-w-xl space-y-2 py-10 text-center text-sm text-muted-foreground">
            <p>Pick a scope below and ask. The assistant searches, counts and reads your chats on its own, shows you what it is doing, and cites the exact messages it used.</p>
            <ul className="mx-auto max-w-md space-y-1 text-left">
              <li>“What are their full names, and when did they first mention it?”</li>
              <li>“How many times did we talk about the trip, and in which months?”</li>
              <li>“Summarise what happened between us in March.”</li>
            </ul>
            <p>Run <span className="font-medium">Analysis → Index for search</span> on a chat to also search by meaning; full analysis adds events, people and a summary.</p>
            {initialScope.kind === "selection" && <p className="font-medium text-foreground">{initialScope.messageIds.length} messages are ready to explain.</p>}
          </div>
        )}
        {messages.map((m) =>
          m.role === "user" ? (
            <div key={m.id} className="flex justify-end">
              <div className="max-w-[75%] whitespace-pre-wrap rounded-2xl bg-primary px-4 py-2 text-sm text-primary-foreground">{m.content}</div>
            </div>
          ) : (
            <AssistantMessage key={m.id} m={m} threadId={threadId} />
          ),
        )}
        {live && (
          <div className="max-w-3xl space-y-3 rounded-2xl bg-background px-4 py-3 shadow-sm" aria-live="polite">
            <div className="flex items-center gap-2 text-sm font-medium">
              <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
              <span>{status}…</span>
              <span className="ml-auto text-xs font-normal text-muted-foreground">{elapsed}s</span>
            </div>
            {live.items.length > 0 && <LiveTrail items={live.items} />}
          </div>
        )}
        {notice && <p className={`max-w-3xl text-sm ${notice.tone === "error" ? "text-destructive" : "text-muted-foreground"}`}>{notice.text}</p>}
        {!running && threadId && messages[messages.length - 1]?.role === "user" && messages[messages.length - 1].id > 0 && (
          <div className="flex items-center gap-3">
            <Button variant="outline" size="sm" onClick={retry}><RotateCcwIcon /> Retry</Button>
            {!notice && <span className="text-xs text-muted-foreground">This question has no answer yet.</span>}
          </div>
        )}
      </div>
      <Composer conversations={conversations} initialScope={initialScope} modelLabel={modelLabel} running={running} stopping={stopping} fixed={!!threadId} onSend={send} onStop={stop} />
    </>
  );
}
