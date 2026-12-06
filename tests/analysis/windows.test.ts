import { describe, expect, it } from "vitest";
import { buildWindows } from "@/server/analysis/windows";

const msg = (id: number, ms: number, body: string, me = id % 2 === 0) => ({ id, sentAtMs: ms, senderIsMe: me, body });
const opts = { partner: "Alex", gapMs: 60_000, maxChars: 200 };

describe("buildWindows", () => {
  it("splits on long silences and keeps text readable", () => {
    const w = buildWindows([msg(1, 0, "hello"), msg(2, 1000, "hi there"), msg(3, 500_000, "next day")], opts);
    expect(w).toHaveLength(2);
    expect(w[0].messageIds).toEqual([1, 2]);
    expect(w[0].text).toContain("Alex: hello");
    expect(w[0].text).toContain("Me: hi there");
    expect(w[1].messageIds).toEqual([3]);
  });

  it("splits oversized runs and overlaps the last two messages", () => {
    const ms = Array.from({ length: 12 }, (_, i) => msg(i + 1, i * 1000, `message number ${i} with some padding text`));
    const w = buildWindows(ms, opts);
    expect(w.length).toBeGreaterThan(1);
    expect(w[1].messageIds.slice(0, 2)).toEqual(w[0].messageIds.slice(-2));
    expect(new Set(w.flatMap((x) => x.messageIds)).size).toBe(12); // nothing lost
  });

  it("skips empty bodies and truncates giant messages", () => {
    const w = buildWindows([msg(1, 0, "   "), msg(2, 1, "x".repeat(5000))], { ...opts, maxChars: 100000 });
    expect(w).toHaveLength(1);
    expect(w[0].messageIds).toEqual([2]);
    expect(w[0].text.length).toBeLessThan(1400);
  });
});
