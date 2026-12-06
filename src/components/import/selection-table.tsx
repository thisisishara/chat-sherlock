"use client";

import { useMemo, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format";
import type { ScanConversation } from "@/server/db/schema";
import { startImport } from "@/app/(app)/import/actions";

type Filter = "all" | "new" | "updated" | "uptodate";

function statusOf(c: ScanConversation): Exclude<Filter, "all"> {
  if (c.existingMessages === 0) return "new";
  return c.newMessages > 0 ? "updated" : "uptodate";
}

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "new", label: "New" },
  { id: "updated", label: "New messages" },
  { id: "uptodate", label: "Up to date" },
];

export function SelectionTable({ importId, conversations }: { importId: string; conversations: ScanConversation[] }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(
    () => conversations.filter((c) => filter === "all" || (!c.isGroup && statusOf(c) === filter)),
    [conversations, filter],
  );
  const selectable = rows.filter((c) => !c.isGroup);
  const groups = conversations.filter((c) => c.isGroup).length;
  const newMsgs = conversations.filter((c) => selected.has(c.key)).reduce((n, c) => n + c.newMessages, 0);

  const toggle = (key: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  const selectNewAndUpdated = () =>
    setSelected(new Set(conversations.filter((c) => !c.isGroup && c.newMessages > 0).map((c) => c.key)));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <Button key={f.id} size="sm" variant={filter === f.id ? "default" : "outline"} onClick={() => setFilter(f.id)}>
            {f.label}
          </Button>
        ))}
        <div className="ml-auto flex gap-2">
          <Button size="sm" variant="outline" onClick={selectNewAndUpdated}>
            Select new &amp; updated
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
            Clear
          </Button>
        </div>
      </div>

      <div className="rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  checked={selectable.length > 0 && selectable.every((c) => selected.has(c.key))}
                  onCheckedChange={(on) => setSelected((s) => {
                    const n = new Set(s);
                    selectable.forEach((c) => (on ? n.add(c.key) : n.delete(c.key)));
                    return n;
                  })}
                  aria-label="Select all shown"
                />
              </TableHead>
              <TableHead>Conversation</TableHead>
              <TableHead className="text-right">Messages</TableHead>
              <TableHead className="text-right">New</TableHead>
              <TableHead>Range</TableHead>
              <TableHead className="text-right">Media</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((c) => {
              const st = statusOf(c);
              return (
                <TableRow key={c.key} className={c.isGroup ? "opacity-50" : undefined}>
                  <TableCell>
                    <Checkbox
                      disabled={c.isGroup}
                      checked={selected.has(c.key)}
                      onCheckedChange={(on) => toggle(c.key, !!on)}
                      aria-label={`Select ${c.displayName}`}
                    />
                  </TableCell>
                  <TableCell className="font-medium">{c.displayName}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.messages.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{c.isGroup ? "—" : c.newMessages.toLocaleString()}</TableCell>
                  <TableCell className="whitespace-nowrap text-muted-foreground">
                    {formatDate(c.firstAt)} → {formatDate(c.lastAt)}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {c.linkedFiles}/{c.mediaMessages}
                  </TableCell>
                  <TableCell>
                    {c.isGroup ? (
                      <Badge variant="outline">Skipped — group chats aren’t supported</Badge>
                    ) : st === "new" ? (
                      <Badge>New</Badge>
                    ) : st === "updated" ? (
                      <Badge variant="secondary">New messages</Badge>
                    ) : (
                      <Badge variant="outline">Up to date</Badge>
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
            {rows.length === 0 && (
              <TableRow>
                <TableCell colSpan={7} className="py-8 text-center text-muted-foreground">
                  Nothing matches this filter.
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-muted-foreground">
          {selected.size} selected · {newMsgs.toLocaleString()} new messages{groups > 0 && ` · ${groups} group chat${groups === 1 ? "" : "s"} skipped`}
        </p>
        <div className="flex items-center gap-3">
          {error && <span className="text-sm text-destructive">{error}</span>}
          <Button
            disabled={selected.size === 0 || pending}
            onClick={() =>
              start(async () => {
                try {
                  setError(null);
                  await startImport(importId, [...selected]);
                } catch (e) {
                  setError(e instanceof Error ? e.message : "Failed to start");
                }
              })
            }
          >
            {pending ? "Starting…" : `Import ${selected.size} conversation${selected.size === 1 ? "" : "s"}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
