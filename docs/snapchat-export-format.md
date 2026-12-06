# Snapchat "My Data" export: format notes

Derived from a real export (Dec 2026, 776 MB zip, 17 conversations, ~249k messages). Structure only; no personal data. Snapchat changes this format from time to time, so the parser (`src/server/importer/snapchat.ts`) is isolated and fixture-tested.

## Layout

```
index.html
json/   chat_history.json  friends.json  snap_history.json  user_profile.json  account.json ...
html/   same content as HTML (chat_history/subpage_<username>.html, ...)   <- not used
chat_media/   <YYYY-MM-DD>_<mediaId>.<ext>        only a subset of media; see below
memories/     saved Memories (out of scope)
```

## json/chat_history.json

An object: **key = conversation id (the other person's username)**, value = array of messages.

```json
{ "<username>": [ { "From": "...", "Media Type": "TEXT", "Created": "2026-12-06 08:21:00 UTC",
    "Content": "...", "Conversation Title": null, "IsSender": true,
    "Created(microseconds)": 1796554860123, "IsSaved": false, "Media IDs": "" } ] }
```

- **`Created(microseconds)` is really epoch *milliseconds*** (13 digits). It always agrees with `Created` (UTC, second precision).
- Arrays are mostly **newest-first** (14 of 17 here), some oldest-first. Normalise by sorting on the timestamp; never rely on file order.
- `From` is the sender's username; `IsSender` is true for the account owner (one distinct `From`).
- `Conversation Title` is null for all 1:1 chats. Group chats are expected to have a title and several senders; they are out of scope and are skipped.
- `Content` is null for some rows and empty for every non-text row.
- No message ids. Two identical messages in the same millisecond are possible in principle, so the dedupe hash includes an occurrence ordinal.

`Media Type` values seen: `TEXT` (98%), `NOTE` (voice note), `MEDIA` (snap/photo/video), `STICKER`, `SHARE`, `BOTRESPONSE`, and system events `STATUS`, `STATUSERASEDMESSAGE`, `STATUSCONVERSATIONCAPTURESCREENSHOT`, `STATUSCONVERSATIONCAPTURERECORD`, `STATUSSAVETOCAMERAROLL`, `STATUSCALLMISSEDVIDEO`, `STATUSCALLMISSEDAUDIO`, `STATUSCALLENDEDAUDIO`, `STATUSSNAPPOSTOPENVIEWINGPOLICY`.

## Media

- `Media IDs` is a string: empty, one id, or several joined with `" | "`.
- Only **36 of ~4,000** media-type messages carried an id (33 of 926 `MEDIA`, 3 of 3,138 `NOTE`), and these are the messages with `IsSaved: true`. Snapchat only exports media for saved chat items.
- Id format: `b~EiAS...` (base64). A file is `chat_media/<date>_<id>.<ext>`; the id is the part after the first `_` up to the first `.`. Observed one file per id. Extensions: jpg, mp4, png, webp, gif, and `<id>.zip.nomedia.mp4|png`.
- 203 of 249 files matched no message id in `chat_history.json` (nothing in the HTML links to them either), so they cannot be attached to a chat message.
- Consequence for the UI: **most media is genuinely absent from the export**. Every `MEDIA`/`NOTE`/`STICKER` message without a linked file renders the "missing" placeholder. If a later backup links a file, it is back-filled.

## json/friends.json

`Friends`, `Deleted Friends`, `Blocked Users`, ... each a list of `{Username, "Display Name", ...}`. Used to give conversations a display name (falls back to the username).
