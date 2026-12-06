import Link from "next/link";
import { notFound } from "next/navigation";
import { SearchButton } from "@/components/search-button";
import { BackButton } from "@/components/back-button";
import { backLabel, safeBack, withBack } from "@/lib/back";
import { DeleteChat } from "@/components/chat/delete-chat";
import { MergeChat } from "@/components/chat/merge-chat";
import { AnalysisPanel } from "@/components/chat/analysis-panel";
import { ChatThread } from "@/components/chat/chat-thread";
import { Button } from "@/components/ui/button";
import { requireApprovedUser } from "@/server/auth/session";
import { getConversation, listMessages } from "@/server/data/messages";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f-]{36}$/;
const int = (v: string | undefined) => (v && /^\d{1,16}$/.test(v) ? Number(v) : undefined);

export default async function ChatPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireApprovedUser();
  const { id } = await params;
  const sp = await searchParams;
  if (!UUID.test(id)) notFound();
  const convo = await getConversation(user.id, id);
  if (!convo) notFound();

  const around = int(sp.around);
  const back = safeBack(sp.back);
  const start = around === undefined && sp.start === "1";
  const page = await listMessages(user.id, id, start ? { first: true, limit: 60 } : { around, limit: 60 });

  return (
    <div className="-m-8 flex h-screen flex-col">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-background px-6 py-3">
        <div>
          {back ? (
            <div className="flex gap-3">
              <Link href={back} className="text-xs text-muted-foreground hover:underline">← Back to {backLabel(back)}</Link>
              {around !== undefined && <Link href={withBack(`/chat/${id}`, back)} className="text-xs text-muted-foreground hover:underline">Latest messages</Link>}
            </div>
          ) : around !== undefined || start ? (
            <div className="flex gap-3">
              <BackButton fallback="/">← Back</BackButton>
              <Link href={`/chat/${id}`} className="text-xs text-muted-foreground hover:underline">Latest messages</Link>
            </div>
          ) : (
            <Link href="/" className="text-xs text-muted-foreground hover:underline">← Library</Link>
          )}
          <h1 className="text-lg font-semibold leading-tight">{convo.displayName}</h1>
          <p className="text-xs text-muted-foreground">@{convo.counterpartUsername} · {convo.messageCount.toLocaleString()} messages</p>
        </div>
        <div className="flex items-center gap-2">
          <SearchButton />
          <Button variant="outline" nativeButton={false} render={<Link href={`/chat/${id}/media`} />}>Media</Button>
          <AnalysisPanel conversationId={id} />
          <Button variant="outline" nativeButton={false} render={<Link href={`/ask?scope=chat&chat=${id}`} />}>Ask about this chat</Button>
          <MergeChat conversationId={id} name={convo.displayName} />
          <DeleteChat conversationId={id} name={convo.displayName} messageCount={convo.messageCount} />
        </div>
      </div>

      {page.messages.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">No messages.</p>
      ) : (
        <ChatThread key={around ?? (start ? "start" : "latest")} conversationId={id} initial={page} highlightId={around} startAtTop={start} partner={convo.displayName} />
      )}
    </div>
  );
}
