import Link from "next/link";
import { SearchIcon } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { requireApprovedUser } from "@/server/auth/session";
import { buildDeps } from "@/server/data/api-keys";
import { listConversations } from "@/server/data/conversations";
import { highlight } from "@/server/search/highlight";
import { runSearch, type Mode, type SearchHit } from "@/server/search";
import { parseQuery } from "@/server/search/parse";
import { withBack } from "@/lib/back";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const PAGE_SIZE = 25;

function Marked({ text, terms }: { text: string; terms: string[] }) {
  return (
    <>
      {highlight(text, terms).map((s, i) => (s.hit ? <mark key={i} className="rounded bg-yellow-200 px-0.5 text-foreground dark:bg-yellow-500/40">{s.text}</mark> : <span key={i}>{s.text}</span>))}
    </>
  );
}

function Card({ h, terms, back }: { h: SearchHit; terms: string[]; back: string }) {
  const ctx = (t: string | null) => (t ? <p className="line-clamp-1 text-xs text-muted-foreground/80">{t}</p> : null);
  return (
    <li>
      <Link href={withBack(`/chat/${h.conversationId}?around=${h.id}`, back)} className="block space-y-1 rounded-xl border bg-background p-3 transition-colors hover:bg-muted/50">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{h.conversationName}</span>
          <span suppressHydrationWarning>{new Date(h.sentAtMs).toISOString().slice(0, 16).replace("T", " ")} UTC</span>
          <span>{h.senderIsMe ? "You" : h.conversationName}</span>
          {h.via.includes("meaning") && <Badge variant="secondary" className="h-4 text-[10px]">meaning</Badge>}
          {h.via.includes("words") && h.via.length > 1 && <Badge variant="outline" className="h-4 text-[10px]">words</Badge>}
        </div>
        {ctx(h.prev)}
        <p className="whitespace-pre-wrap break-words text-sm"><Marked text={h.body} terms={terms} /></p>
        {ctx(h.next)}
      </Link>
    </li>
  );
}

export default async function SearchPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireApprovedUser();
  const sp = await searchParams;
  const convos = await listConversations(user.id);

  const q = (sp.q ?? "").slice(0, 300);
  const mode: Mode = sp.mode === "meaning" || sp.mode === "both" ? sp.mode : "words";
  const chat = sp.chat && UUID.test(sp.chat) && convos.some((c) => c.id === sp.chat) ? sp.chat : "";
  const who = sp.who === "me" || sp.who === "them" ? sp.who : "";
  const from = sp.from && DAY.test(sp.from) ? sp.from : "";
  const to = sp.to && DAY.test(sp.to) ? sp.to : "";
  const page = Math.max(0, Math.min(Number(sp.page) || 0, 400));

  let embedder = null;
  if (q.trim() && mode !== "words") {
    try {
      embedder = (await buildDeps(user, { embed: true, llm: false })).embedder;
    } catch {}
  }
  const result = q.trim()
    ? await runSearch(
        user.id,
        {
          q,
          mode,
          page,
          pageSize: PAGE_SIZE,
          filters: {
            conversationId: chat || undefined,
            who: who || undefined,
            fromMs: from ? Date.parse(`${from}T00:00:00Z`) : undefined,
            toMs: to ? Date.parse(`${to}T00:00:00Z`) + 86_400_000 : undefined,
          },
        },
        embedder,
      )
    : null;

  const terms = parseQuery(q).terms;
  const link = (n: number) => {
    const u = new URLSearchParams({ q, mode, ...(chat && { chat }), ...(who && { who }), ...(from && { from }), ...(to && { to }), page: String(n) });
    return `/search?${u}`;
  };

  return (
    <div className="max-w-4xl space-y-5">
      {chat ? (
        <Link href={`/chat/${chat}`} className="-mb-3 block text-xs text-muted-foreground hover:underline">← Back to {convos.find((c) => c.id === chat)?.displayName ?? "chat"}</Link>
      ) : (
        <Link href="/" className="-mb-3 block text-xs text-muted-foreground hover:underline">← Library</Link>
      )}
      <PageHeader title="Search" subtitle="Find individual messages across your chats." />

      <form action="/search" className="space-y-3 rounded-xl border bg-background p-4">
        <div className="flex gap-2">
          <Input name="q" defaultValue={q} placeholder='Try: hab   ·   "buenos días"   ·   pizza -pineapple' autoFocus className="flex-1" />
          <NativeSelect name="mode" defaultValue={mode} aria-label="Search type">
            <option value="words">Words</option>
            <option value="meaning">Meaning</option>
            <option value="both">Words + meaning</option>
          </NativeSelect>
          <Button type="submit"><SearchIcon /> Search</Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <NativeSelect className="max-w-56" name="chat" defaultValue={chat} aria-label="Chat">
            <option value="">All chats</option>
            {convos.map((c) => <option key={c.id} value={c.id}>{c.displayName}</option>)}
          </NativeSelect>
          <NativeSelect name="who" defaultValue={who} aria-label="Sender">
            <option value="">Anyone</option>
            <option value="me">Only me</option>
            <option value="them">Only them</option>
          </NativeSelect>
          <span className="text-muted-foreground">from</span>
          <Input type="date" name="from" defaultValue={from} className="h-8 w-40" aria-label="From date" />
          <span className="text-muted-foreground">to</span>
          <Input type="date" name="to" defaultValue={to} className="h-8 w-40" aria-label="To date" />
        </div>
        <p className="text-xs text-muted-foreground">
          Words matches any part of a word, ignores accents and capitals, and needs every word. Use “quotes” for an exact phrase and -word to exclude. Meaning finds messages about the same thing in other words; it sends your query and the text of the closest passages to OpenAI, and needs the chat to be indexed.
        </p>
      </form>

      {result && (
        <div className="space-y-3">
          {result.notes.map((n) => <p key={n} className="rounded-lg border border-yellow-400/60 bg-yellow-50 p-2 text-sm dark:bg-yellow-950/20">{n}</p>)}
          <p className="text-sm text-muted-foreground">
            {result.total !== null
              ? `${result.totalCapped ? "10,000+" : result.total.toLocaleString()} message${result.total === 1 ? "" : "s"}${result.total > PAGE_SIZE ? `, showing ${page * PAGE_SIZE + 1}–${page * PAGE_SIZE + result.hits.length}` : ""}`
              : `${result.hits.length} closest message${result.hits.length === 1 ? "" : "s"}`}
          </p>
          {result.hits.length > 0 && <ul className="space-y-2">{result.hits.map((h) => <Card key={h.id} h={h} terms={terms} back={link(page)} />)}</ul>}
          {result.hits.length === 0 && result.similar.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No messages match.</p>}

          {result.paged && (page > 0 || (result.total ?? 0) > (page + 1) * PAGE_SIZE) && (
            <div className="flex justify-between">
              {page > 0 ? <Button nativeButton={false} variant="outline" size="sm" render={<Link href={link(page - 1)} />}>← Newer matches</Button> : <span />}
              {(result.total ?? 0) > (page + 1) * PAGE_SIZE && <Button nativeButton={false} variant="outline" size="sm" render={<Link href={link(page + 1)} />}>More matches →</Button>}
            </div>
          )}

          {result.similar.length > 0 && (
            <div className="space-y-2 pt-2">
              <h2 className="text-sm font-medium">Similar spellings</h2>
              <ul className="space-y-2">{result.similar.map((h) => <Card key={h.id} h={h} terms={[]} back={link(page)} />)}</ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
