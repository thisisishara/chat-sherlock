"use client";

import { useState, useTransition } from "react";
import { MergeIcon } from "lucide-react";
import { mergeChatAction, mergePreviewAction, mergeTargetsAction } from "@/app/(app)/chat/[id]/actions";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import type { MergePreview, MergeTarget } from "@/server/data/merge";

const Name = ({ v }: { v: string | null }) => <b className="text-foreground">{v ?? "—"}</b>;

/** "Merge into…": move this chat's messages into another chat (e.g. the start of a conversation from another app). */
export function MergeChat({ conversationId, name }: { conversationId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const [targets, setTargets] = useState<MergeTarget[] | null>(null);
  const [targetId, setTargetId] = useState("");
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function reset() {
    setTargetId("");
    setPreview(null);
    setError(null);
  }

  return (
    <>
      <Button
        variant="outline"
        onClick={() => {
          setOpen(true);
          if (!targets) start(async () => setTargets(await mergeTargetsAction(conversationId)));
        }}
      >
        <MergeIcon /> Merge
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(o) => {
          if (pending) return;
          setOpen(o);
          if (!o) reset();
        }}
      >
        <AlertDialogContent className="sm:max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle>Merge {name} into another chat</AlertDialogTitle>
            <AlertDialogDescription>
              Use this when two chats are the same conversation, for example its beginning on another app. Every message moves into the chat you
              pick, and this chat disappears.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-4 text-sm">
            <div className="space-y-1.5">
              <label htmlFor="merge-target" className="block text-xs text-muted-foreground">Merge into</label>
              <NativeSelect
                id="merge-target"
                className="w-full"
                value={targetId}
                disabled={pending || !targets}
                onChange={(e) => {
                  const id = e.target.value;
                  setTargetId(id);
                  setPreview(null);
                  setError(null);
                  if (id) start(async () => setPreview(await mergePreviewAction(conversationId, id)));
                }}
              >
                <option value="">{targets ? (targets.length ? "Choose a chat…" : "No other chats") : "Loading…"}</option>
                {targets?.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.displayName} (@{t.counterpartUsername}) · {t.messageCount.toLocaleString()} messages
                  </option>
                ))}
              </NativeSelect>
            </div>

            {preview && (
              <div className="space-y-2 rounded-lg border border-yellow-400/60 bg-yellow-50 p-3 leading-6 dark:bg-yellow-950/20">
                <p>
                  {preview.source.messageCount.toLocaleString()} messages move into <Name v={preview.target.displayName} /> (now {preview.target.messageCount.toLocaleString()}).
                </p>
                <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                  <li>
                    Your messages, sent as <Name v={preview.source.me} />, will show as <Name v={preview.target.me ?? preview.source.me} />.
                  </li>
                  <li>
                    Their messages, sent as <Name v={preview.source.other} />, will show as <Name v={preview.target.other} />.
                  </li>
                  <li>Messages already in that chat are not duplicated. Importing this chat’s export again adds to the merged chat.</li>
                  <li>This chat’s own search index and analysis are dropped; run Analysis on the merged chat to include the moved messages.</li>
                </ul>
                <p className="font-medium">This can’t be undone.</p>
              </div>
            )}

            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex justify-end gap-2 pt-1">
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
              <Button
                type="button"
                disabled={!preview || pending}
                onClick={() =>
                  start(async () => {
                    const r = await mergeChatAction(conversationId, targetId);
                    if (r?.error) setError(r.error);
                  })
                }
              >
                {pending && preview ? "Merging…" : "Merge permanently"}
              </Button>
            </div>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
