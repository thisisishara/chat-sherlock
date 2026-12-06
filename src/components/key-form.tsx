"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { saveKey } from "@/app/(app)/settings/actions";

export function KeyForm({ provider, hasOwn }: { provider: string; hasOwn: boolean }) {
  const [state, action, pending] = useActionState(saveKey, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="provider" value={provider} />
      <Input name="key" type="password" autoComplete="off" placeholder={hasOwn ? "Replace your key…" : "Paste your API key…"} className="w-80" required />
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Save key"}</Button>
      {state.error && <span className="text-sm text-destructive">{state.error}</span>}
      {state.ok && <span className="text-sm text-muted-foreground">Saved.</span>}
    </form>
  );
}
