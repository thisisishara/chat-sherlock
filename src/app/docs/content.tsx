import { A, C, H2, H3, Note, OL, P, Pre, Table, UL } from "./prose";

export type DocPage = { slug: string; title: string; summary: string; body: () => React.ReactNode };

const GENERIC_EXAMPLE = `
{
  "format": "chat-sherlock/v1",
  "me": "ishara",
  "conversations": [
    {
      "key": "alex",
      "displayName": "Alex Rivera",
      "messages": [
        { "at": "2024-03-01T18:22:05Z", "from": "alex",   "text": "hey, still on for Berlin?" },
        { "at": "2024-03-01T18:23:10Z", "from": "ishara", "text": "yes! booking tonight" },
        { "at": "2024-03-01T18:24:00Z", "from": "alex",   "kind": "media" }
      ]
    }
  ]
}`;

const SINGLE_EXAMPLE = `
{
  "me": "ishara",
  "with": "alex",
  "messages": [
    { "at": "2024-03-01T18:22:05Z", "from": "alex",   "text": "hey" },
    { "at": 1709317390000,          "from": "ishara", "text": "hi!" }
  ]
}`;

const WHATSAPP_SCRIPT = `
// whatsapp-to-generic.mjs: node whatsapp-to-generic.mjs _chat.txt "Your Name" > chat.json
import { readFileSync } from "node:fs";
const [file, me] = process.argv.slice(2);
const line = /^\\[?(\\d{1,2})\\/(\\d{1,2})\\/(\\d{2,4}),? (\\d{1,2}):(\\d{2})(?::(\\d{2}))?\\]? (?:- )?([^:]+): (.*)$/;
const messages = [];
for (const l of readFileSync(file, "utf8").split(/\\r?\\n/)) {
  const m = l.match(line);
  if (!m) { if (messages.length) messages.at(-1).text += "\\n" + l; continue; }
  const [, d, mo, y, h, mi, s = "0", from, text] = m;
  const year = y.length === 2 ? 2000 + Number(y) : Number(y);
  const at = new Date(year, mo - 1, d, h, mi, s).toISOString(); // check day/month order for your locale
  messages.push({ at, from: from.trim(), text });
}
console.log(JSON.stringify({ format: "chat-sherlock/v1", me, conversations: [{ messages }] }, null, 2));`;

export const DOCS: DocPage[] = [
  {
    slug: "getting-started",
    title: "Getting started",
    summary: "What chat-sherlock does and the usual path through it.",
    body: () => (
      <>
        <P>
          chat-sherlock keeps your one-to-one chat history on your own machine, lets you browse and search it, and answers questions about it with
          an AI model of your choice. Nothing leaves the machine until you explicitly start an analysis or ask a question.
        </P>
        <H2>The usual path</H2>
        <OL>
          <li>
            <b>Import</b> a Snapchat backup or a chat in the generic JSON format. See <A href="/docs/import">Importing chats</A>.
          </li>
          <li>
            <b>Browse</b> it in the Library: open a chat, scroll, jump to dates, view media. See <A href="/docs/library">Library and chat viewer</A>.
          </li>
          <li>
            <b>Search</b> by words (free, local) or by meaning (needs an index). See <A href="/docs/search">Search</A>.
          </li>
          <li>
            Optionally <b>index</b> or run a <b>full analysis</b> on a chat. See <A href="/docs/analysis">Indexing and full analysis</A>.
          </li>
          <li>
            <b>Ask</b> questions about all chats, one chat, a selection or a period. See <A href="/docs/ask">Ask</A>.
          </li>
        </OL>
        <H2>Before you use AI features</H2>
        <P>
          Analysis and Ask need an API key. Add your own under <b>Settings</b>, or ask the admin to let you use the shared key. See{" "}
          <A href="/docs/settings">Settings, keys and usage</A>.
        </P>
        <H2>What is supported</H2>
        <UL>
          <li>One-to-one conversations. Group chats are detected and skipped.</li>
          <li>Snapchat “My Data” exports (JSON format), including chat media present in the export.</li>
          <li>Any other platform, after converting it to the <A href="/docs/generic-format">generic JSON format</A> (text only for now).</li>
        </UL>
      </>
    ),
  },
  {
    slug: "import",
    title: "Importing chats",
    summary: "Uploading, the inbox folder, choosing conversations and re-importing.",
    body: () => (
      <>
        <H2>Choose a source</H2>
        <P>On the Import page, pick where the chat comes from, then choose the file:</P>
        <Table
          head={["Source", "File", "What you get"]}
          rows={[
            ["Snapchat", <C key="z">.zip</C>, "Messages, saved flags and any chat media included in the export."],
            ["Generic JSON", <C key="j">.json</C>, <>Messages from any platform, converted to the <A href="/docs/generic-format">generic format</A>.</>],
          ]}
        />
        <H3>Getting your Snapchat export</H3>
        <OL>
          <li>In Snapchat (or accounts.snapchat.com) open <b>My Data</b>.</li>
          <li>
            Select <b>Chat history</b> (and <b>Chat media</b> if you want photos and voice notes), and make sure <b>JSON</b> export is enabled.
          </li>
          <li>Submit the request and download the .zip when Snapchat emails you. Don’t unzip it.</li>
        </OL>
        <Note>
          A backup without <C>json/chat_history.json</C> is rejected: that means the export was made without the JSON option.
        </Note>
        <H2>Upload or inbox folder</H2>
        <UL>
          <li>
            <b>Upload</b> streams the file to this machine, up to the <C>MAX_UPLOAD_GB</C> limit (20 GB by default).
          </li>
          <li>
            <b>Inbox folder</b>: for very large backups, drop the file into the inbox folder (<C>LOCAL_INBOX_DIR</C>, default <C>.local/inbox</C>).
            It appears on the Import page with a <b>Scan</b> button and is read in place, never copied. <C>.zip</C> files are treated as Snapchat and{" "}
            <C>.json</C> files as generic.
          </li>
        </UL>
        <H2>Scan, select, import</H2>
        <OL>
          <li>
            <b>Scan</b> reads the file (no media yet) and lists every conversation with message counts, date range, media, and how many messages
            are <b>new</b> compared with what you already imported.
          </li>
          <li>
            <b>Select</b> the conversations to import. Filters: <b>New</b>, <b>New messages</b>, <b>Up to date</b>; “Select new &amp; updated” picks
            everything with something new. Group chats are greyed out and can’t be selected.
          </li>
          <li>
            <b>Import</b> runs in the background; the page shows progress and can be closed. When it finishes you get per-chat counts.
          </li>
        </OL>
        <H2>Re-importing newer exports</H2>
        <P>
          Import a newer export of the same chats any time. Messages are matched by a fingerprint (chat, sender, time, type, text), so only new
          messages are added and importing the same file twice changes nothing. With Snapchat, a newer backup can also fill in media that was
          missing before (“back-fill”).
        </P>
        <Note>
          Chats from different sources never merge on their own: a generic chat keyed “alex” and a Snapchat chat with “alex” stay separate. If they
          are the same conversation, use <A href="/docs/library#merge">Merge</A> on the chat page.
        </Note>
        <H2>If something goes wrong</H2>
        <UL>
          <li>A failed scan shows the reason (for example a malformed JSON file, with the conversation and message number). Fix the file and upload it again, or use <b>Retry scan</b>.</li>
          <li><b>Discard</b> removes an import that hasn’t been committed, and its uploaded file.</li>
          <li>Imports run in the worker; if progress never moves, check that the <C>worker</C> container is running.</li>
        </UL>
      </>
    ),
  },
  {
    slug: "generic-format",
    title: "Generic JSON format",
    summary: "Bring chats from WhatsApp, Telegram, SMS or anywhere else.",
    body: () => (
      <>
        <P>
          Any chat can be imported once it is converted to this small JSON format. Write it by hand, export it from a script, or ask an AI to
          convert an export for you. Choose <b>Generic JSON</b> on the Import page.
        </P>
        <H2>Full format</H2>
        <Pre>{GENERIC_EXAMPLE}</Pre>
        <H2>Fields</H2>
        <Table
          head={["Field", "Required", "Meaning"]}
          rows={[
            [<C key="f">format</C>, "no", <>If present, must be <C>chat-sherlock/v1</C>.</>],
            [<C key="m">me</C>, "yes", <>Your name exactly as it appears in <C>from</C> (case doesn’t matter). Decides which messages are yours.</>],
            [<C key="c">conversations</C>, "yes*", "A list of chats. *Or put messages at the top level for a single chat (below)."],
            [<C key="k">key</C>, "no", <>Stable id for the chat. Re-imports match on it, so keep it the same between files. Defaults to <C>with</C>, then to the other person’s name.</>],
            [<C key="w">with</C>, "no", "The other person. Used as the key if there is no key."],
            [<C key="d">displayName</C>, "no", "Name shown in the Library. Defaults to the key."],
            [<C key="a">messages[].at</C>, "yes", <>When it was sent: ISO 8601 (<C>2024-03-01T18:22:05Z</C>, include a timezone) or epoch milliseconds.</>],
            [<C key="fr">messages[].from</C>, "yes", "Who sent it."],
            [<C key="t">messages[].text</C>, "no", "The message text. May be empty for media."],
            [<C key="ki">messages[].kind</C>, "no", <><C>text</C> (default), <C>media</C>, <C>voice</C>, <C>sticker</C>, <C>share</C>, <C>status</C> or <C>other</C>.</>],
          ]}
        />
        <H2>Single chat shorthand</H2>
        <Pre>{SINGLE_EXAMPLE}</Pre>
        <H2>Rules</H2>
        <UL>
          <li>Messages can be in any order; they are sorted by time.</li>
          <li>A chat with more than one other sender counts as a group chat and is skipped.</li>
          <li>Two chats in one file can’t share a key.</li>
          <li>
            Re-importing is safe: a message identical in time, sender, kind and text is only stored once. Changing the text or timestamp of an old
            message makes it a new message, so convert exports the same way each time.
          </li>
          <li>Attachments aren’t imported yet: mark them with a <C>kind</C> and they show as “Missing” placeholders in the viewer.</li>
        </UL>
        <H2>Example: converting a WhatsApp export</H2>
        <P>
          In WhatsApp, open the chat → <b>Export chat</b> → <b>Without media</b>. This script turns the resulting <C>_chat.txt</C> into the
          generic format. Date formats vary by phone locale, so check a few messages after importing.
        </P>
        <Pre>{WHATSAPP_SCRIPT}</Pre>
      </>
    ),
  },
  {
    slug: "library",
    title: "Library and chat viewer",
    summary: "Browsing chats, jumping around, media and missing media.",
    body: () => (
      <>
        <H2>Library</H2>
        <P>The Library lists every imported chat with its message count and date range. Open one to read it.</P>
        <H2>Reading a chat</H2>
        <UL>
          <li>Messages load in pages; use <b>Load older</b> / <b>Load newer</b> to move through long chats.</li>
          <li>Links from search results, Ask sources and the media gallery jump straight to the message, with a <b>Back</b> link to where you came from.</li>
          <li>The side panel shows counts, analysis status and the chat’s import history.</li>
        </UL>
        <H2>Media</H2>
        <UL>
          <li>Photos, videos and voice notes present in a backup are shown inline and in the chat’s <b>Media</b> gallery (All / Photos / Videos / Audio, with arrow-key lightbox).</li>
          <li>
            Media a message refers to but no backup contained shows a placeholder with a <b>Missing</b> badge. This is normal: Snapchat exports omit
            most media. A later backup that contains the file links it automatically.
          </li>
          <li>Media is only served to you, through a signed-in route; files are never public.</li>
        </UL>
        <H2>Selecting messages</H2>
        <P>
          Hover a message and tick its checkbox, then shift-click to extend. The bar at the bottom offers <b>Explain / Ask</b>, which opens Ask with
          those messages (up to 500) as the scope.
        </P>
        <H2 id="merge">Merging chats</H2>
        <P>
          When two chats are the same conversation, for example you started talking on one app and moved to Snapchat, open the one to fold in
          and choose <b>Merge</b>, then pick the chat to merge it into.
        </P>
        <UL>
          <li>Every message moves into the chosen chat, in date order, and the merged-away chat disappears from the Library.</li>
          <li>
            Sender names are unified: your messages take your name in the chosen chat, theirs take the other person’s name there. Who sent what is
            kept exactly.
          </li>
          <li>Importing the merged-away chat’s export again later adds any new messages to the merged chat, without duplicates.</li>
          <li>
            Its own search index and analysis are dropped. If the chosen chat was indexed or analysed, its Analysis panel shows the moved messages as
            not yet processed: run it again and only those are sent.
          </li>
          <li>Ask threads about the merged-away chat now point at the merged chat. A merge can’t be undone.</li>
        </UL>
        <H2>Deleting a chat</H2>
        <P>Deleting a chat removes its messages, analysis and import history from the database. Importing the same export again brings it back.</P>
      </>
    ),
  },
  {
    slug: "search",
    title: "Search",
    summary: "Exact words, meaning, or both.",
    body: () => (
      <>
        <P>
          Open <b>Search</b> from the sidebar box or a chat’s header. Results are single messages with highlights, a line of context each side and
          a link into the chat. Filter by chat, sender and dates.
        </P>
        <H2>Modes</H2>
        <Table
          head={["Mode", "How it works", "Needs"]}
          rows={[
            ["Words", "Matches text, ignoring case and accents. Partial words work (hab finds hablar). Suggests similar spellings when there are few hits.", "Nothing: runs locally."],
            ["Meaning", "Finds messages about the same thing, even with different words.", "An indexed chat and an OpenAI key. Sends your query and nearby passages to OpenAI."],
            ["Words + meaning", "Both lists merged.", "Same as Meaning."],
          ]}
        />
        <H2>Word syntax</H2>
        <UL>
          <li><C>berlin trip</C>: both words must appear.</li>
          <li><C>&quot;see you soon&quot;</C>: exact phrase.</li>
          <li><C>-work</C>: exclude messages containing the word.</li>
        </UL>
      </>
    ),
  },
  {
    slug: "analysis",
    title: "Indexing and full analysis",
    summary: "What each option does, what it costs, and what it sends.",
    body: () => (
      <>
        <P>
          Importing never sends anything anywhere. AI processing is opt-in, per chat: open a chat and use the <b>Analysis</b> panel.
        </P>
        <Table
          head={["Option", "What it does", "Sent to"]}
          rows={[
            [<b key="i">Index for search</b>, "Splits the chat into passages and embeds them. Enables Meaning search and makes Ask much better at finding things.", "OpenAI (embeddings)"],
            [<b key="f">Full analysis</b>, "Indexing, plus extraction of events (what happened, when) and entities (people, places, things), plus a dossier summarising the relationship.", "OpenAI (embeddings) and your language model"],
          ]}
        />
        <H2>Before it starts</H2>
        <P>
          Clicking either option shows a rough token estimate and which providers will receive the chat’s text. Nothing is sent until you press{" "}
          <b>Send and start</b>.
        </P>
        <H2>While it runs</H2>
        <UL>
          <li>It runs in the background worker; you can leave the page. Progress is shown in the panel.</li>
          <li>It survives restarts and failures: it continues from what is still pending rather than starting over.</li>
          <li>Token usage is logged under <b>Settings → Usage</b>.</li>
        </UL>
        <H2>After new imports</H2>
        <P>
          Analysis is incremental. When you import newer messages the panel shows how many are not yet processed; running it again only processes
          those.
        </P>
        <H2>Which should I use?</H2>
        <UL>
          <li><b>Index</b> is cheap and is enough for good Meaning search and most Ask questions.</li>
          <li><b>Full analysis</b> costs more but helps with “when did…”, “who is…” and timeline questions, and gives Ask a summary of each chat.</li>
        </UL>
      </>
    ),
  },
  {
    slug: "ask",
    title: "Ask",
    summary: "Asking questions about your chats, scopes, sources and privacy.",
    body: () => (
      <>
        <P>
          Ask is a research assistant: it reads and searches your chats with tools (word search, meaning search, reading around a message, counting,
          read-only SQL over your messages, events and entities) until it can answer, then cites the messages it used.
        </P>
        <H2>Scopes</H2>
        <Table
          head={["Scope", "Use it for", "Example"]}
          rows={[
            ["All chats", "Anything across everyone.", "When did I first mention the new job to anyone?"],
            ["One chat", "Questions about one person.", "What did we decide about Berlin?"],
            ["Selection", "Explaining specific messages you selected in a chat.", "What was this argument about?"],
            ["Period", "A date range in one chat or all chats.", "What was going on in March 2023?"],
          ]}
        />
        <P>
          The scope is enforced by the tools, not just the prompt: a one-chat question can’t read other chats, and a period question can’t read
          outside the period. A thread keeps the scope it started with.
        </P>
        <H2>Starting a question</H2>
        <UL>
          <li>From the <b>Ask</b> page (choose the scope), from <b>Ask about this chat</b> in a chat, or from <b>Explain / Ask</b> on selected messages.</li>
          <li>A live card shows each step while it works, with <b>Stop</b>. You can switch threads or pages; the research continues and you can come back.</li>
          <li>If it fails or is stopped, <b>Retry</b> asks the same question again.</li>
        </UL>
        <H2>Reading the answer</H2>
        <UL>
          <li><C>[1]</C> markers cite messages. <b>Sources</b> lists them; <b>Open</b> jumps to the message in its chat.</li>
          <li><b>How I found this</b> shows every tool call it made.</li>
          <li>After several steps it re-reads its draft critically and may dig further before answering.</li>
        </UL>
        <H2>Tips</H2>
        <UL>
          <li>Index the chats you ask about most: meaning search makes a big difference.</li>
          <li>Be specific with names and time ranges; use Period for “what happened when” questions.</li>
          <li>Follow-up questions in the same thread remember earlier answers.</li>
        </UL>
        <Note>
          Privacy: your question and the messages Ask reads are sent to the language model (and meaning search sends text to OpenAI). Nothing is
          sent until you press Ask, and the composer names the model.
        </Note>
      </>
    ),
  },
  {
    slug: "settings",
    title: "Settings, keys and usage",
    summary: "API keys, the shared key, models and the usage log.",
    body: () => (
      <>
        <H2>API keys</H2>
        <UL>
          <li>Add your own OpenAI and/or Anthropic key under <b>Settings</b>. Keys are encrypted on this machine and only used for your requests.</li>
          <li>If you have no key of your own, the shared server key is used only if the admin enabled it for you (“Using the shared key”).</li>
          <li>Embeddings (indexing, meaning search) always use OpenAI. The language model is set by the server (<C>DEFAULT_LLM_*</C>, and optionally <C>ASK_LLM_*</C> for Ask).</li>
        </UL>
        <H2>Usage</H2>
        <P>
          Settings lists token usage for the last 30 days by provider and model. Costs appear only if the server has prices configured.
        </P>
      </>
    ),
  },
  {
    slug: "privacy",
    title: "Privacy and your data",
    summary: "Where data lives, what is sent where, backups.",
    body: () => (
      <>
        <H2>Where your data lives</H2>
        <UL>
          <li>Everything is stored locally in the <C>.local/</C> folder of the app: the database and media files.</li>
          <li>Every user sees only their own imports, chats, analysis and Ask threads.</li>
          <li>Uploaded files are deleted after a successful import; inbox files are never modified.</li>
        </UL>
        <H2>What is sent to AI providers</H2>
        <Table
          head={["Action", "Sent"]}
          rows={[
            ["Import, browse, word search", "Nothing."],
            ["Index for search", "The chat’s text, to OpenAI."],
            ["Full analysis", "The chat’s text, to OpenAI and the language model."],
            ["Meaning search", "Your query and nearby passages, to OpenAI."],
            ["Ask", "Your question and the messages it reads, to the language model."],
          ]}
        />
        <H2>Backups</H2>
        <P>
          The server admin can back up the database with <C>npm run db:backup</C>; media files in <C>.local/storage/media</C> can be copied as-is.
        </P>
      </>
    ),
  },
  {
    slug: "access",
    title: "Accounts and access",
    summary: "Signing in, approval, and the admin page.",
    body: () => (
      <>
        <UL>
          <li>Sign in with GitHub. New accounts wait on an “Approval needed” page until the admin approves them.</li>
          <li>The admin manages people under <b>Admin</b>: approve, deny, revoke, and allow use of the shared API key. Changes apply immediately.</li>
          <li>Revoking access doesn’t delete the person’s data.</li>
        </UL>
      </>
    ),
  },
];

export function getDoc(slug: string) {
  return DOCS.find((d) => d.slug === slug);
}
