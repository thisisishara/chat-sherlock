"use client";

import { useState, useTransition } from "react";
import { Trash2Icon } from "lucide-react";
import { deleteChatAction } from "@/app/(app)/chat/[id]/actions";
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** Permanent delete behind a type-the-name confirmation. */
export function DeleteChat({ conversationId, name, messageCount }: { conversationId: string; name: string; messageCount: number }) {
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const matches = typed.trim().toLowerCase() === name.trim().toLowerCase();

  return (
    <>
      <Button variant="destructive" onClick={() => setOpen(true)}>
        <Trash2Icon /> Delete
      </Button>
      <AlertDialog
        open={open}
        onOpenChange={(o) => {
          if (pending) return;
          setOpen(o);
          if (!o) {
            setTyped("");
            setError(null);
          }
        }}
      >
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this chat permanently?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes <b>{name}</b> and its {messageCount.toLocaleString()} messages from chat-sherlock, along with everything built from them: search index, analysis, events, people and the dossier. Media files used only by this chat are deleted too. Ask threads that mention it keep their text.
              <br />
              <br />
              It can’t be undone here. Your original backup is not touched, so importing it again brings the chat back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <form
            className="space-y-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!matches) return;
              setError(null);
              start(async () => {
                const r = await deleteChatAction(conversationId, typed);
                if (r?.error) setError(r.error);
              });
            }}
          >
            <label className="block text-xs text-muted-foreground">Type <b className="text-foreground">{name}</b> to confirm</label>
            <Input autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={name} disabled={pending} autoComplete="off" />
            {error && <p className="text-xs text-destructive">{error}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>Cancel</Button>
              <Button type="submit" variant="destructive" disabled={!matches || pending}>{pending ? "Deleting…" : "Delete forever"}</Button>
            </div>
          </form>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
