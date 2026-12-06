import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DOCS, getDoc } from "../content";

export function generateStaticParams() {
  return DOCS.map((d) => ({ slug: d.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const doc = getDoc((await params).slug);
  return { title: doc ? `${doc.title} · chat-sherlock docs` : "chat-sherlock docs" };
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const doc = getDoc(slug);
  if (!doc) notFound();
  const i = DOCS.indexOf(doc);
  const prev = DOCS[i - 1];
  const next = DOCS[i + 1];
  return (
    <>
      <h1 className="text-3xl font-semibold tracking-tight">{doc.title}</h1>
      <p className="mt-2 text-muted-foreground">{doc.summary}</p>
      <div className="mt-8">{doc.body()}</div>
      <nav className="mt-12 flex justify-between border-t pt-6 text-sm">
        {prev ? <Link href={`/docs/${prev.slug}`} className="hover:underline">← {prev.title}</Link> : <span />}
        {next ? <Link href={`/docs/${next.slug}`} className="hover:underline">{next.title} →</Link> : <span />}
      </nav>
    </>
  );
}
