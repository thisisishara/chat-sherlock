import { describe, expect, it } from "vitest";
import { ExportFormatError, kindOf, mediaIdFromFileName, normalizeConversation, parseMediaIds } from "@/server/importer/snapchat";

const msg = (o: Record<string, unknown>) => ({
  From: "alex", "Media Type": "TEXT", Created: "2026-01-01 00:00:00 UTC", Content: "hi", "Conversation Title": null,
  IsSender: false, "Created(microseconds)": 1_000, IsSaved: false, "Media IDs": "", ...o,
});

describe("small helpers", () => {
  it("maps media types to kinds", () => {
    expect(kindOf("TEXT")).toBe("text");
    expect(kindOf("NOTE")).toBe("voice");
    expect(kindOf("MEDIA")).toBe("media");
    expect(kindOf("STICKER")).toBe("sticker");
    expect(kindOf("STATUSCONVERSATIONCAPTURESCREENSHOT")).toBe("status");
    expect(kindOf("SOMETHING_NEW")).toBe("other");
  });
  it("splits media ids", () => {
    expect(parseMediaIds("")).toEqual([]);
    expect(parseMediaIds("a")).toEqual(["a"]);
    expect(parseMediaIds("a | b | a")).toEqual(["a", "b"]);
  });
  it("extracts the media id from file names", () => {
    expect(mediaIdFromFileName("chat_media/2025-06-08_b~EiASabc.jpg")).toBe("b~EiASabc");
    expect(mediaIdFromFileName("chat_media/2025-07-18_b~EiASabc.zip.nomedia.mp4")).toBe("b~EiASabc");
    expect(mediaIdFromFileName("chat_media/nounderscore.jpg")).toBeNull();
  });
});

describe("normalizeConversation", () => {
  it("orders oldest-first whatever the file order", () => {
    const desc = normalizeConversation("alex", [msg({ "Created(microseconds)": 3000, Content: "c" }), msg({ "Created(microseconds)": 2000, Content: "b" }), msg({ "Created(microseconds)": 1000, Content: "a" })]);
    const asc = normalizeConversation("alex", [msg({ "Created(microseconds)": 1000, Content: "a" }), msg({ "Created(microseconds)": 2000, Content: "b" }), msg({ "Created(microseconds)": 3000, Content: "c" })]);
    expect(desc.messages.map((m) => m.body)).toEqual(["a", "b", "c"]);
    expect(asc.messages.map((m) => m.body)).toEqual(["a", "b", "c"]);
    // identical messages hash identically regardless of file order
    expect(desc.messages.map((m) => m.contentHash.toString("hex"))).toEqual(asc.messages.map((m) => m.contentHash.toString("hex")));
  });

  it("gives identical same-millisecond messages different hashes (ordinal)", () => {
    const c = normalizeConversation("alex", [msg({}), msg({})]);
    expect(c.messages[0].contentHash.equals(c.messages[1].contentHash)).toBe(false);
  });

  it("keeps hashes stable when Media IDs or IsSaved change", () => {
    const a = normalizeConversation("alex", [msg({ "Media Type": "NOTE", Content: "" })]);
    const b = normalizeConversation("alex", [msg({ "Media Type": "NOTE", Content: "", "Media IDs": "b~X", IsSaved: true })]);
    expect(a.messages[0].contentHash.equals(b.messages[0].contentHash)).toBe(true);
    expect(b.messages[0].mediaIds).toEqual(["b~X"]);
    expect(b.messages[0].isSaved).toBe(true);
  });

  it("tells me from them and detects groups", () => {
    const one = normalizeConversation("alex", [msg({ IsSender: true, From: "me_user" }), msg({})]);
    expect(one.meUsername).toBe("me_user");
    expect(one.isGroup).toBe(false);
    const titled = normalizeConversation("g", [msg({ "Conversation Title": "The gang" })]);
    expect(titled.isGroup).toBe(true);
    const many = normalizeConversation("g", [msg({ From: "a" }), msg({ From: "b" })]);
    expect(many.isGroup).toBe(true);
  });

  it("treats null/empty content as no body", () => {
    const c = normalizeConversation("alex", [msg({ Content: null }), msg({ "Created(microseconds)": 2, Content: "" })]);
    expect(c.messages.every((m) => m.body === null)).toBe(true);
  });

  it("rejects malformed data without echoing content", () => {
    expect(() => normalizeConversation("alex", { nope: 1 })).toThrow(ExportFormatError);
    expect(() => normalizeConversation("alex", [{ From: "x" }])).toThrow(ExportFormatError);
  });
});
