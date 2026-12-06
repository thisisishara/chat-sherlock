"use client";

import { useRouter } from "next/navigation";

/** Goes back in history (e.g. from a chat opened via a search hit to the results), or to `fallback` when there is none. */
export function BackButton({ fallback, children }: { fallback: string; children: React.ReactNode }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="text-xs text-muted-foreground hover:underline"
      onClick={() => (window.history.length > 1 ? router.back() : router.push(fallback))}
    >
      {children}
    </button>
  );
}
