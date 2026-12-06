import "server-only";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** POST JSON with retry/backoff on 429 and 5xx. Never puts request bodies or keys in errors. */
export async function postJson(url: string, headers: Record<string, string>, body: unknown, label: string): Promise<unknown> {
  let lastStatus = 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    } catch {
      lastStatus = 0;
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    if (res.ok) return res.json();
    lastStatus = res.status;
    if (res.status === 429 || res.status >= 500) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : 1000 * 2 ** attempt);
      continue;
    }
    let detail = "";
    try {
      const j = (await res.json()) as { error?: { message?: string } | string };
      detail = typeof j.error === "string" ? j.error : (j.error?.message ?? "");
    } catch {}
    throw new Error(`${label} request failed (${res.status})${detail ? `: ${detail.slice(0, 200)}` : ""}`);
  }
  throw new Error(`${label} request failed${lastStatus ? ` (${lastStatus})` : " (network error)"} after retries`);
}

/** Parses a JSON object out of a model reply, tolerating code fences or surrounding prose. */
export function parseJsonLoose(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new Error("Model did not return valid JSON");
  }
}
