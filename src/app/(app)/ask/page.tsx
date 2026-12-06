import Link from "next/link";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { AskConversation } from "@/components/ask/conversation";
import { ThreadList } from "@/components/ask/thread-list";
import { Button } from "@/components/ui/button";
import { requireApprovedUser } from "@/server/auth/session";
import { chosenModels } from "@/server/data/api-keys";
import { getThread, listThreads } from "@/server/data/ask";
import { listConversations } from "@/server/data/conversations";
import { getRunState, runningThreads } from "@/server/ask/runs";
import { scopeSchema, type Scope } from "@/server/ask/types";
import { deleteThreadAction } from "./actions";

export const dynamic = "force-dynamic";

function scopeLabel(s: Scope, names: Map<string, string>) {
  return s.kind === "all" ? "All chats" : s.kind === "chat" ? `Chat: ${names.get(s.conversationId) ?? "?"}` : s.kind === "selection" ? `${s.messageIds.length} selected messages` : `${s.conversationId ? names.get(s.conversationId) : "All chats"}, ${s.from} → ${s.to}`;
}

export default async function AskPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireApprovedUser();
  const sp = await searchParams;
  const [threads, convos] = await Promise.all([listThreads(user.id), listConversations(user.id)]);
  const names = new Map(convos.map((c) => [c.id, c.displayName]));
  const current = sp.thread ? await getThread(user.id, sp.thread) : null;
  const [initialRun, running] = await Promise.all([current ? getRunState(user.id, current.thread.id) : null, runningThreads(user.id)]);

  // Scope: an existing thread keeps its own; for a new question the URL (from "Explain / Ask" in a chat), else all chats.
  const uuid = /^[0-9a-f-]{36}$/;
  let initial: Scope = { kind: "all" };
  if (current) initial = current.thread.scope;
  else if (sp.scope === "chat" && sp.chat && uuid.test(sp.chat)) initial = { kind: "chat", conversationId: sp.chat };
  else if (sp.scope === "selection" && sp.chat && sp.messages) {
    const ids = sp.messages.split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0).slice(0, 500);
    const p = scopeSchema.safeParse({ kind: "selection", conversationId: sp.chat, messageIds: ids });
    if (p.success) initial = p.data;
  }

  const m = chosenModels("ask");
  const modelLabel = m.llmModel ? `${m.llmProvider} (${m.llmModel})` : null;

  return (
    <div className="-m-8 flex h-screen">
      <aside className="flex w-64 shrink-0 flex-col border-r bg-background">
        <div className="p-3">
          <Button nativeButton={false} variant="outline" className="w-full" render={<Link href="/ask" />}><PlusIcon /> New question</Button>
        </div>
        <ThreadList threads={threads.map((t) => ({ id: t.id, title: t.title, scopeLabel: scopeLabel(t.scope, names) }))} currentId={current?.thread.id} initialRunning={running} />
      </aside>

      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center justify-between border-b bg-background px-6 py-3">
          <div>
            <h1 className="text-lg font-semibold leading-tight">{current?.thread.title ?? "Ask"}</h1>
            <p className="text-xs text-muted-foreground">{current ? scopeLabel(current.thread.scope, names) : "Ask anything about your chats, one chat, some messages or a period."}</p>
          </div>
          {current && (
            <form action={deleteThreadAction}>
              <input type="hidden" name="id" value={current.thread.id} />
              <Button type="submit" variant="ghost" size="sm"><Trash2Icon /> Delete</Button>
            </form>
          )}
        </div>

        <AskConversation
          key={current?.thread.id ?? "new"}
          threadId={current?.thread.id}
          initialMessages={current?.messages ?? []}
          initialRun={initialRun}
          conversations={convos.map((c) => ({ id: c.id, name: c.displayName }))}
          initialScope={initial}
          modelLabel={modelLabel}
        />
      </section>
    </div>
  );
}
