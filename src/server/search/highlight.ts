/** Lower-cases and strips accents one character at a time, so the result has exactly the same length as the input. */
export function fold(s: string): string {
  let out = "";
  for (const ch of s) {
    const base = ch.normalize("NFD")[0].toLowerCase();
    out += base.length === ch.length ? base : ch.toLowerCase().slice(0, ch.length).padEnd(ch.length, " ");
  }
  return out;
}

export type Segment = { text: string; hit: boolean };

/** Where each term occurs in `body`, ignoring case and accents. Overlaps are merged. */
export function findRanges(body: string, terms: string[]): [number, number][] {
  const hay = fold(body);
  const ranges: [number, number][] = [];
  for (const t of terms) {
    const needle = fold(t.trim());
    if (!needle) continue;
    for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) ranges.push([i, i + needle.length]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/** Splits `body` into highlighted / plain segments, shortened around the first match when it is long. */
export function highlight(body: string, terms: string[], maxLen = 220): Segment[] {
  const ranges = findRanges(body, terms);
  let start = 0;
  let end = body.length;
  if (body.length > maxLen) {
    start = ranges.length ? Math.max(0, ranges[0][0] - 70) : 0;
    end = Math.min(body.length, start + maxLen);
  }
  const segs: Segment[] = [];
  if (start > 0) segs.push({ text: "…", hit: false });
  let pos = start;
  for (const [a, b] of ranges) {
    if (b <= start || a >= end) continue;
    const s = Math.max(a, start);
    const e = Math.min(b, end);
    if (s > pos) segs.push({ text: body.slice(pos, s), hit: false });
    segs.push({ text: body.slice(s, e), hit: true });
    pos = e;
  }
  if (pos < end) segs.push({ text: body.slice(pos, end), hit: false });
  if (end < body.length) segs.push({ text: "…", hit: false });
  return segs;
}
