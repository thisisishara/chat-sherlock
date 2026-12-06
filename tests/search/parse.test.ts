import { describe, expect, it } from "vitest";
import { findRanges, fold, highlight } from "@/server/search/highlight";
import { extractKeywords, parseQuery } from "@/server/search/parse";

describe("parseQuery", () => {
  it("splits words, phrases and exclusions", () => {
    expect(parseQuery('hab "buenos días" -spam -"no thanks"')).toEqual({ terms: ["hab", "buenos días"], exclude: ["spam", "no thanks"] });
  });
  it("trims punctuation, de-duplicates and caps the number of terms", () => {
    expect(parseQuery("hello, hello! (world)").terms).toEqual(["hello", "world"]);
    expect(parseQuery("a1 b2 c3 d4 e5 f6 g7 h8 i9 j0").terms).toHaveLength(8);
  });
  it("ignores empty input", () => {
    expect(parseQuery("   ")).toEqual({ terms: [], exclude: [] });
    expect(parseQuery('""')).toEqual({ terms: [], exclude: [] });
  });
});

describe("extractKeywords", () => {
  it("keeps content words in English and Spanish, drops filler, keeps quoted phrases whole", () => {
    expect(extractKeywords('What does the word "buenos días" mean when Maria says hablando?')).toEqual(["buenos días", "word", "mean", "maria", "says", "hablando"]);
    expect(extractKeywords("¿Cuándo fuimos a la playa?")).toEqual(["fuimos", "playa"]);
  });
});

describe("highlight", () => {
  it("folds case and accents without changing length", () => {
    expect(fold("Está ÑANDÚ")).toBe("esta nandu");
    expect(fold("Está").length).toBe(4);
  });
  it("finds partial words ignoring accents and merges overlaps", () => {
    expect(findRanges("Estaba hablando español", ["habl", "espanol"])).toEqual([[7, 11], [16, 23]]);
    expect(findRanges("aaaa", ["aa", "aaa"])).toEqual([[0, 4]]);
  });
  it("shortens long text around the first match", () => {
    const body = `${"x ".repeat(200)}needle ${"y ".repeat(200)}`;
    const segs = highlight(body, ["needle"], 100);
    expect(segs.some((s) => s.hit && s.text === "needle")).toBe(true);
    expect(segs.map((s) => s.text).join("").length).toBeLessThan(120);
    expect(segs[0].text).toBe("…");
  });
  it("returns plain text when there are no terms", () => {
    expect(highlight("hello", [])).toEqual([{ text: "hello", hit: false }]);
  });
});
