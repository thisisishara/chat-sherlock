import Link from "next/link";
import { DOCS } from "./content";

export default function DocsHome() {
  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">chat-sherlock guide</h1>
      <p className="mt-2 text-muted-foreground">How to import, browse, search, analyse and ask questions about your chats.</p>
      <ul className="mt-8 grid gap-3 sm:grid-cols-2">
        {DOCS.map((d) => (
          <li key={d.slug}>
            <Link href={`/docs/${d.slug}`} className="block h-full rounded-xl border bg-card p-4 hover:bg-muted/50">
              <div className="font-medium">{d.title}</div>
              <div className="mt-1 text-sm text-muted-foreground">{d.summary}</div>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
