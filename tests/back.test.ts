import { describe, expect, it } from "vitest";
import { backLabel, safeBack, withBack } from "@/lib/back";

describe("back links", () => {
  it("accepts only same-site paths", () => {
    expect(safeBack("/ask?thread=abc")).toBe("/ask?thread=abc");
    for (const bad of [null, undefined, "", "https://evil.test", "//evil.test", "/\\evil", "ask", "/a\nb", "/" + "x".repeat(700)]) expect(safeBack(bad as string)).toBeNull();
  });
  it("names where you came from", () => {
    expect(backLabel("/ask?thread=1")).toBe("Ask");
    expect(backLabel("/search?q=a")).toBe("search results");
    expect(backLabel("/chat/abc/media?kind=image")).toBe("media");
    expect(backLabel("/chat/abc")).toBe("chat");
    expect(backLabel("/")).toBe("Library");
    expect(backLabel("/unknown")).toBe("previous page");
  });
  it("appends the back target with the right separator", () => {
    expect(withBack("/chat/1?around=5", "/ask?thread=2")).toBe("/chat/1?around=5&back=%2Fask%3Fthread%3D2");
    expect(withBack("/chat/1", "/")).toBe("/chat/1?back=%2F");
  });
});
