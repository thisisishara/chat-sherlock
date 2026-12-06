import { describe, expect, it } from "vitest";
import { parseGeneric, parseGenericText } from "@/server/importer/generic";
import { ExportFormatError } from "@/server/importer/snapchat";

const T = "2024-03-01T18:00:00Z";
const T_MS = Date.parse(T);

describe("generic JSON format", () => {
  it("normalizes the full format: keys namespaced, sorted oldest first, me detected case-insensitively", () => {
    const f = parseGeneric({
      format: "chat-sherlock/v1",
      me: "Ishara",
      conversations: [
        {
          key: "alex",
          displayName: "Alex R.",
          messages: [
            { at: "2024-03-01T18:00:02Z", from: "alex", text: "second" },
            { at: T, from: "ishara", text: "first" },
            { at: T_MS + 5000, from: "alex", kind: "media" },
          ],
        },
      ],
    });
    expect(f.me).toBe("Ishara");
    const c = f.conversations[0];
    expect(c).toMatchObject({ key: "generic:alex", displayName: "Alex R.", isGroup: false, meUsername: "Ishara" });
    expect(c.messages.map((m) => [m.sentAtMs - T_MS, m.senderIsMe, m.kind, m.body])).toEqual([
      [0, true, "text", "first"],
      [2000, false, "text", "second"],
      [5000, false, "media", null],
    ]);
    expect(c.messages[0].senderUsername).toBe("Ishara");
    expect(c.messages[2].mediaType).toBe("MEDIA");
  });

  it("accepts the single-chat shorthand and derives the key from `with` or the other sender", () => {
    const withKey = parseGeneric({ me: "me", with: "sam", messages: [{ at: T, from: "me", text: "hi" }] });
    expect(withKey.conversations[0].key).toBe("generic:sam");
    const derived = parseGeneric({ me: "me", messages: [{ at: T, from: "me", text: "hi" }, { at: T, from: "Kim", text: "yo" }] });
    expect(derived.conversations[0]).toMatchObject({ key: "generic:Kim", displayName: "Kim" });
  });

  it("gives identical messages distinct, stable hashes (re-import safe)", () => {
    const input = { me: "me", with: "a", messages: [{ at: T, from: "a", text: "ha" }, { at: T, from: "a", text: "ha" }] };
    const one = parseGeneric(input).conversations[0].messages.map((m) => m.contentHash.toString("hex"));
    const two = parseGeneric(structuredClone(input)).conversations[0].messages.map((m) => m.contentHash.toString("hex"));
    expect(new Set(one).size).toBe(2);
    expect(one).toEqual(two);
  });

  it("flags chats with more than one other sender as groups", () => {
    const f = parseGeneric({ me: "me", with: "x", messages: [{ at: T, from: "a", text: "1" }, { at: T, from: "b", text: "2" }] });
    expect(f.conversations[0].isGroup).toBe(true);
  });

  it.each([
    ["not json", "{", /Not valid JSON/],
    ["no me", JSON.stringify({ messages: [] }), /"me" is required/],
    ["wrong format", JSON.stringify({ format: "other/v9", me: "m", messages: [] }), /Unsupported "format"/],
    ["no conversations", JSON.stringify({ me: "m" }), /No conversations/],
    ["bad time", JSON.stringify({ me: "m", with: "a", messages: [{ at: "yesterday", from: "a" }] }), /Conversation 1, message 1: "at"/],
    ["no from", JSON.stringify({ me: "m", with: "a", messages: [{ at: T }] }), /"from" is required/],
    ["bad kind", JSON.stringify({ me: "m", with: "a", messages: [{ at: T, from: "a", kind: "gif" }] }), /"kind" must be one of/],
    ["duplicate key", JSON.stringify({ me: "m", conversations: [{ key: "a", messages: [] }, { key: "a", messages: [] }] }), /share the key "a"/],
    ["unnamed", JSON.stringify({ me: "m", conversations: [{ messages: [{ at: T, from: "m", text: "hi" }] }] }), /give it a "key"/],
  ])("rejects %s with a helpful message", (_, text, msg) => {
    expect(() => parseGenericText(text)).toThrow(ExportFormatError);
    expect(() => parseGenericText(text)).toThrow(msg);
  });
});
