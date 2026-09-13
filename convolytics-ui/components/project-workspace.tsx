"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { notify } from "@/lib/notify";
import { Hint } from "@/components/hint";
import {
  ArrowLeft,
  Download,
  LoaderCircle,
  MessageSquare,
  MessagesSquare,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Send,
  Settings2,
  Square,
  Trash2,
  Upload,
} from "lucide-react";

import { StatusBadge } from "@/components/status-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { api, apiForm } from "@/lib/api";
import { canResume, isRunning, money, renderAnswer, tokens } from "@/lib/format";
import type { ChatSession, ProjectStatus, ProjectUsage, QAItem } from "@/lib/types";
import { cn } from "@/lib/utils";

export function ProjectWorkspace({ projectId }: { projectId: number }) {
  const router = useRouter();
  const [status, setStatus] = useState<ProjectStatus | null>(null);
  const [chats, setChats] = useState<ChatSession[]>([]);
  const [chatId, setChatId] = useState<number | null>(null);
  const [qa, setQa] = useState<QAItem[]>([]);
  const [usage, setUsage] = useState<ProjectUsage | null>(null);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const logRef = useRef<HTMLDivElement>(null);
  const chatRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function loadStatus() {
    const data = await api<ProjectStatus>(`/api/projects/${projectId}/status`);
    setStatus(data);
    return data;
  }

  async function loadChats(preferredId?: number | null) {
    const rows = await api<ChatSession[]>(`/api/projects/${projectId}/chats`);
    setChats(rows);
    const nextId =
      (preferredId && rows.some((chat) => chat.id === preferredId) && preferredId) ||
      rows[0]?.id ||
      null;
    setChatId(nextId);
    return nextId;
  }

  async function loadQa(id: number | null) {
    if (!id) {
      setQa([]);
      return;
    }
    setQa(await api<QAItem[]>(`/api/projects/${projectId}/qa?chat_id=${id}`));
  }

  async function loadUsage() {
    setUsage(await api<ProjectUsage>(`/api/projects/${projectId}/usage`));
  }

  async function refresh(preferredChatId?: number | null) {
    const current = await loadStatus();
    if (current.status === "completed") {
      const nextChat = await loadChats(preferredChatId ?? chatId);
      await loadQa(nextChat);
    }
    await loadUsage();
  }

  useEffect(() => {
    const boot = window.setTimeout(() => {
      void refresh().catch((error: Error) => notify.error("Could not load project", error.message));
    }, 0);
    return () => window.clearTimeout(boot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      void refresh(chatId).catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, chatId]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [status?.logs]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight });
  }, [qa, asking]);

  async function postAction(path: string, loading: string, success: string) {
    await notify.promise(
      api(path, { method: "POST" }).then(() => refresh(chatId)),
      { loading, success }
    );
  }

  async function ask() {
    const q = question.trim();
    if (!q || !status || status.status !== "completed") return;
    setAsking(true);
    setQuestion("");
    try {
      await notify.promise(
        api(`/api/projects/${projectId}/ask`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ question: q, chat_id: chatId }),
        }).then(() => refresh(chatId)),
        {
          loading: "Working through context...",
          success: "Answer ready",
        }
      );
    } catch {
      return;
    } finally {
      setAsking(false);
    }
  }

  async function createChat() {
    try {
      const created = await notify.promise(
        api<{ id: number }>(`/api/projects/${projectId}/chats`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: "New chat" }),
        }),
        {
          loading: "Creating chat...",
          success: "New chat ready",
        }
      );
      await refresh(created.id);
    } catch {
      return;
    }
  }

  async function exportConversation() {
    await notify.promise(
      (async () => {
        const res = await fetch(`/api/projects/${projectId}/conversation/export`);
        if (!res.ok) {
          throw new Error("Unable to export conversation");
        }
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `project-${projectId}-conversation.json`;
        link.click();
        URL.revokeObjectURL(url);
      })(),
      {
        loading: "Exporting conversation...",
        success: "Backup ready",
      }
    );
  }

  const completed = status?.status === "completed";
  const actions = status ? (
    <>
      {status.status === "pending" && (
        <Hint label="Start extraction, indexing, and memory synthesis">
          <Button size="sm" onClick={() => void postAction(`/api/projects/${projectId}/initialize`, "Starting extraction...", "Initialization started")}>
            <Play /> Initialize
          </Button>
        </Hint>
      )}
      {canResume(status.status) && (
        <Hint label="Continue the pipeline from the last checkpoint">
          <Button size="sm" onClick={() => void postAction(`/api/projects/${projectId}/resume`, "Resuming pipeline...", "Pipeline resumed")}>
            <Play /> Resume
          </Button>
        </Hint>
      )}
      {isRunning(status.status) && (
        <>
          <Hint label="Pause at the next safe checkpoint">
            <Button size="sm" variant="outline" onClick={() => void postAction(`/api/projects/${projectId}/pause`, "Requesting pause...", "Pause requested")}>
              <Pause /> Pause
            </Button>
          </Hint>
          <Hint label="Stop processing at the next checkpoint">
            <Button size="sm" variant="destructive" onClick={() => void postAction(`/api/projects/${projectId}/cancel`, "Requesting cancel...", "Cancel requested")}>
              <Square /> Cancel
            </Button>
          </Hint>
        </>
      )}
      <Hint label="Merge more messages from a two-person JSON export">
        <Button size="sm" variant="outline" onClick={() => fileRef.current?.click()}>
          <Upload /> Add messages
        </Button>
      </Hint>
      <Hint label="Download the current conversation JSON">
        <Button size="sm" variant="outline" onClick={() => void exportConversation()}>
          <Download /> Export
        </Button>
      </Hint>
      <Hint label="Wipe extracted data and run the pipeline again">
        <Button size="sm" variant="outline" onClick={() => void postAction(`/api/projects/${projectId}/restart`, "Restarting pipeline...", "Restarting from scratch")}>
          <RotateCcw /> Restart
        </Button>
      </Hint>
      <Hint label="Permanently delete this project and its vectors">
        <Button size="sm" variant="destructive" onClick={() => setDeleteOpen(true)}>
          <Trash2 /> Delete
        </Button>
      </Hint>
    </>
  ) : null;

  const sidebar = (
    <aside className="flex w-64 shrink-0 flex-col border-r bg-sidebar">
      <div className="p-4">
        <Link
          href="/"
          className="mb-5 inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" /> All projects
        </Link>
        <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Project</p>
        <h2 className="mt-1 truncate text-sm font-semibold">{status?.name || `Project #${projectId}`}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{status?.status?.toUpperCase()}</p>
        <Hint label="Start a new question thread for this project">
          <Button className="mt-4 w-full" size="sm" disabled={!completed} onClick={() => void createChat()}>
            <Plus /> New chat
          </Button>
        </Hint>
      </div>
      <Separator />
      <ScrollArea className="flex-1 p-3">
        <p className="mb-2 px-1 text-[11px] uppercase tracking-wider text-muted-foreground">Chats</p>
        {chats.length === 0 ? (
          <Empty className="min-h-40 border-0 px-1 py-8">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <MessagesSquare />
              </EmptyMedia>
              <EmptyTitle>No chats yet</EmptyTitle>
              <EmptyDescription>Start a thread after the project finishes processing.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="grid gap-1">
            {chats.map((chat) => (
              <button
                key={chat.id}
                className={cn(
                  "cursor-pointer truncate rounded-lg px-2.5 py-2 text-left text-sm",
                  chat.id === chatId ? "bg-sidebar-accent font-medium" : "text-muted-foreground hover:bg-sidebar-accent/60"
                )}
                onClick={() => {
                  setChatId(chat.id);
                  void loadQa(chat.id);
                }}
              >
                {chat.title}
              </button>
            ))}
          </div>
        )}
      </ScrollArea>
      <div className="border-t p-3">
        <Button variant="ghost" className="w-full justify-start" onClick={() => setSettingsOpen(true)}>
          <Settings2 /> Project settings
        </Button>
      </div>
    </aside>
  );

  return (
    <div className="flex min-h-screen">
      {sidebar}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex items-start justify-between gap-4 border-b p-5">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold">{status?.name || "Project"}</h1>
              {status && <StatusBadge status={status.status} progress={status.progress} />}
            </div>
            <p className="mt-1 text-sm text-muted-foreground">
              {status ? `${status.llm_provider} / ${status.llm_model}` : "Loading..."}
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2">{actions}</div>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json"
          className="hidden"
          onChange={async (event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (!file) return;
            try {
              await notify.promise(
                apiForm<{ added_messages?: number }>(
                  `/api/projects/${projectId}/conversation/upload`,
                  file
                ).then(async (data) => {
                  await refresh(chatId);
                  return data;
                }),
                {
                  loading: "Merging conversation...",
                  success: (data) => `Merged ${data.added_messages || 0} new messages`,
                }
              );
            } catch {
              return;
            }
          }}
        />

        <div className="grid flex-1 grid-cols-1 gap-5 overflow-y-auto p-5 xl:grid-cols-[minmax(0,1.5fr)_20rem]">
          {!completed ? (
            <Card className="min-h-112">
              <CardHeader>
                <CardTitle>Processing</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <div className="mb-2 flex justify-between text-xs text-muted-foreground">
                    <span>{status?.status || "loading"}</span>
                    <span>{status?.progress || 0}%</span>
                  </div>
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div className="h-full bg-primary transition-all" style={{ width: `${status?.progress || 0}%` }} />
                  </div>
                </div>
                <div ref={logRef} className="h-72 overflow-y-auto rounded-lg border bg-background p-3 font-mono text-xs leading-6">
                  {(status?.logs || []).map((log, index) => (
                    <div key={`${log.timestamp}-${index}`}>
                      <span className="text-muted-foreground">[{log.timestamp}]</span> {log.log_message}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>
          ) : (
            <Card className="flex min-h-112 flex-col">
              <CardHeader>
                <CardTitle>Dialogue</CardTitle>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-3">
                <div ref={chatRef} className="flex flex-1 flex-col gap-4 overflow-y-auto rounded-lg border bg-background p-4">
                  {qa.length === 0 && !asking ? (
                    <Empty className="border-0 p-4">
                      <EmptyHeader>
                        <EmptyMedia variant="icon">
                          <MessageSquare />
                        </EmptyMedia>
                        <EmptyTitle>No questions yet</EmptyTitle>
                        <EmptyDescription>
                          Ask about facts, turning points, or preferences in this conversation.
                        </EmptyDescription>
                      </EmptyHeader>
                    </Empty>
                  ) : (
                    qa.map((item, index) => (
                      <div key={index} className="flex flex-col gap-2">
                        <div className="flex justify-end">
                          <div className="max-w-[80%] rounded-2xl bg-primary px-3 py-2 text-sm text-primary-foreground">
                            {item.question}
                          </div>
                        </div>
                        <div className="max-w-[85%] rounded-2xl border bg-card px-3 py-2 text-sm">
                          <p className="whitespace-pre-wrap">{renderAnswer(item.answer?.answer)}</p>
                          {item.answer?.bottom_line != null && (
                            <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
                              <span className="font-medium text-foreground">Bottom line:</span>{" "}
                              {renderAnswer(item.answer.bottom_line)}
                            </p>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                  {asking && (
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <LoaderCircle className="size-3.5 animate-spin" /> Working through context...
                    </div>
                  )}
                </div>
                <form
                  className="flex gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void ask();
                  }}
                >
                  <Input
                    value={question}
                    onChange={(event) => setQuestion(event.target.value)}
                    placeholder="Ask about facts, turning points, or preferences..."
                    disabled={asking}
                  />
                  <Button type="submit" disabled={asking || !question.trim()}>
                    <Send /> Ask
                  </Button>
                </form>
              </CardContent>
            </Card>
          )}

          <Card className="h-fit">
            <CardHeader>
              <CardTitle>Usage & cost</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="rounded-lg border p-3">
                <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Total cost</p>
                <p className="mt-1 text-xl font-semibold">{money(usage?.total_cost || 0)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Total tokens</p>
                <p className="mt-1 text-lg font-semibold">{tokens(usage?.total_tokens || 0)}</p>
              </div>
              <div className="rounded-lg border p-3">
                <p className="text-[11px] uppercase tracking-wider text-muted-foreground">Operations</p>
                <p className="mt-1 text-lg font-semibold">{usage?.operations.length || 0}</p>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Project settings</DialogTitle>
          </DialogHeader>
          <div className="flex flex-wrap gap-2">{actions}</div>
          <div ref={logRef} className="h-64 overflow-y-auto rounded-lg border bg-background p-3 font-mono text-xs leading-6">
            {(status?.logs || []).map((log, index) => (
              <div key={`${log.timestamp}-${index}`}>
                <span className="text-muted-foreground">[{log.timestamp}]</span> {log.log_message}
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this project?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes extracted vectors, logs, and database records for {status?.name}. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={async () => {
                await notify.promise(api(`/api/projects/${projectId}`, { method: "DELETE" }), {
                  loading: "Deleting project...",
                  success: "Project deleted",
                });
                router.push("/");
              }}
            >
              Delete project
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
