# Generic import format (`chat-sherlock/v1`)

A small JSON format any platform can be converted to. Parser: `src/server/importer/generic.ts` (pure, unit-tested in `tests/importer/generic.test.ts`). Users see the same reference at `/docs/generic-format`.

```json
{
  "format": "chat-sherlock/v1",
  "me": "ishara",
  "conversations": [
    {
      "key": "alex",
      "displayName": "Alex Rivera",
      "messages": [
        { "at": "2024-03-01T18:22:05Z", "from": "alex", "text": "hey" },
        { "at": 1709317390000, "from": "ishara", "text": "hi!", "kind": "text" }
      ]
    }
  ]
}
```

Single-chat shorthand: `{ "me": "...", "with": "alex", "messages": [...] }`.

| Field | Required | Notes |
| --- | --- | --- |
| `format` | no | If present must be `chat-sherlock/v1`. |
| `me` | yes | Compared case-insensitively with `from` to set `sender_is_me`. |
| `conversations[].key` | no | Defaults to `with`, then the first non-me sender. Stored as `generic:<key>`. |
| `conversations[].displayName` | no | Defaults to the key. |
| `messages[].at` | yes | ISO 8601 string or epoch milliseconds. |
| `messages[].from` | yes | Sender name. |
| `messages[].text` | no | Empty/absent → `body` NULL. |
| `messages[].kind` | no | `text` (default) `media voice sticker share status other`. Stored `media_type` = upper-cased kind. |

## Behaviour

- **Namespacing:** keys are prefixed `generic:` so they never collide with Snapchat keys (which stay unprefixed) in `unique(user_id, key)`.
- **Dedupe:** same `contentHash` as Snapchat: `sha256(key | lower(sender) | ms | media type | text | ordinal)`. Re-importing is idempotent; editing an old message's text or time makes a new row.
- **Groups:** more than one distinct non-me sender → `isGroup`, skipped like Snapchat groups.
- **Media:** none. Media kinds produce messages with no `message_media` rows, which the viewer shows as text-less media messages.
- **Size:** the file is read whole (bounded by `MAX_UPLOAD_GB`); Snapchat exports are streamed because they are much larger.
- **Errors:** `ExportFormatError` with the conversation/message number, shown on the import page.

## Adding another platform

1. Add it to `src/lib/platforms.ts` (label, extension, hint).
2. Write a parser that returns `NormalizedConversation`s (see `snapchat.ts`, `generic.ts`) and scan/commit functions that reuse `importConversation`, `refreshConversationStats`, `writeConversationImports` (`commit.ts`) and `countExisting` (`scan.ts`).
3. Register it in `src/server/importer/adapters.ts`.
4. New migration extending the `imports.platform` check; update the `platform` enum in `schema.ts`.
5. Prefix its conversation keys (`<platform>:`) and add a user doc page in `src/app/docs/content.tsx`.
