import { describe, expect, it } from "vitest";
import { timeAgo } from "@/lib/format";

describe("timeAgo", () => {
  const now = new Date("2026-12-06T12:00:00Z");
  it("handles empty and recent", () => {
    expect(timeAgo(null, now)).toBe("—");
    expect(timeAgo(new Date("2026-12-06T11:59:30Z"), now)).toBe("just now");
  });
  it("formats minutes, hours, days", () => {
    expect(timeAgo(new Date("2026-12-06T11:30:00Z"), now)).toBe("30 min ago");
    expect(timeAgo(new Date("2026-12-06T07:00:00Z"), now)).toBe("5 h ago");
    expect(timeAgo(new Date("2026-12-04T12:00:00Z"), now)).toBe("2 d ago");
  });
});
