import type { Metadata } from "next";
import Link from "next/link";
import { DocsNav } from "./docs-nav";

export const metadata: Metadata = { title: "chat-sherlock docs" };

/** User documentation. Opened in its own tab from the app sidebar; signed-in only (proxy). */
export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r bg-card p-4">
        <Link href="/docs" className="flex items-center gap-2 px-1 pb-2">
          <span className="size-5 rounded-md bg-yellow-300" aria-hidden />
          <span className="font-semibold tracking-tight">chat-sherlock</span>
          <span className="text-sm text-muted-foreground">docs</span>
        </Link>
        <DocsNav />
        <Link href="/" className="mt-auto px-3 text-sm text-muted-foreground hover:text-foreground">
          ← Open the app
        </Link>
      </aside>
      <main className="min-w-0 flex-1 bg-muted/30 px-8 py-10">
        <article className="mx-auto max-w-3xl">{children}</article>
      </main>
    </div>
  );
}
