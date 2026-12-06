/**
 * "Back" that remembers where you came from. Links into a chat carry `?back=<path>`; the chat page then offers
 * "← Back to <where>" pointing at exactly that page (an Ask thread, the search results, the media gallery…)
 * instead of guessing from browser history.
 */

/** Only same-site paths: starts with a single "/", no scheme, no backslashes. */
export function safeBack(raw: string | null | undefined): string | null {
  if (!raw || raw.length > 600 || !raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || /[\u0000-\u001f]/.test(raw)) return null;
  return raw;
}

export function backLabel(path: string): string {
  const p = path.split("?")[0];
  if (p === "/ask") return "Ask";
  if (p === "/search") return "search results";
  if (/^\/chat\/[^/]+\/media$/.test(p)) return "media";
  if (/^\/chat\/[^/]+$/.test(p)) return "chat";
  if (p === "/") return "Library";
  if (p.startsWith("/import")) return "imports";
  return "previous page";
}

export const withBack = (href: string, back: string) => `${href}${href.includes("?") ? "&" : "?"}back=${encodeURIComponent(back)}`;
