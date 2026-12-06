import "server-only";
import { sql } from "drizzle-orm";
import { getDb, getPool } from "../db";
import { getEnv } from "../env";
import type { AiDeps, ChatMsg, Usage } from "../ai/types";
import { formatLine, periodBounds } from "./format";
import { MSG_COLS, TOOLS, describeArgs, line, remember, roster, rosterLine, toSeen, toolByName, ToolError, type ToolCtx, type UsageEntry } from "./tools";
import { scopeSchema, type AskEvent, type Scope, type Source } from "./types";

export type Step = { tool: string; args: string; headline: string; ok: boolean; ms: number };

const MAX_PARALLEL_CALLS = 6;
const CONTEXT_BUDGET_CHARS = 220_000; // tool output across one answer; past this the agent must wrap up
const MAX_CITATIONS = 30;
const ROSTER_LIMIT = 40;

const SYSTEM = `You are the research assistant inside chat-sherlock, a private app that holds one person's Snapchat one-to-one chat history. You answer their questions about those chats, working like a careful investigator: you gather evidence with tools, read it, and only then answer.

How the data looks
- "Me" is the account owner (the person asking). Every other speaker is named by the chat's display name. Snapchat exports only display names and @usernames, so a person's real full name is known only if someone wrote it in a message.
- Messages are shown as: #id [UTC time] Sender: text. The #id is the message's identity: you cite it and can read around it. Times are UTC. Messages can be in any language (often English and Spanish mixed), with slang, typos and abbreviations. Media (photos, videos, stickers, voice notes) have no text, only a type.
- The chats are private and informal. Do not moralise. Be accurate and specific.

How to work
1. Decide what evidence would settle the question, then get it with tools. Don't answer from the roster or from general knowledge about people. A few rounds of tool calls is normal; simple lookups need one or two.
2. Search more than once. If a search comes back empty or thin, vary it: shorter stems (partial words match, so "cumple" finds "cumpleaños"), synonyms, the other language, fuzzy=true, match="any", or search_meaning for concepts. Search both sides of the conversation (sender me / them). Never conclude something doesn't exist after a single failed search.
3. Read before you conclude. A hit is one line; use read_messages around it to see who said what to whom, replies, jokes and corrections. Don't misattribute: check the sender on the line.
4. Use the right tool for the question:
   - "who / what is this chat" → conversation_overview, then look for introductions in the messages.
   - Names ("what is their full name?"): call find_full_names for each part of the name you know (the display name, the handle's word part, and the user's own name when asked), then confirm the best candidates by reading the example messages. Mind who wrote a candidate: the user often writes the other person's full name, and people state their own in introductions ("my name is", "me llamo", "soy", "call me", "apellido", "last name"). A username like esther_g7848 is only a handle. If the parts appear in different messages, say which message each came from. Never answer "not found" for a name question without having run find_full_names. For "Me", also try the account owner's profile name and the names others call them.
   - Judging name candidates: the most frequent, longest capitalised form is usually the real one. Many people (especially Spanish speakers) have one or two given names and TWO surnames, and nicknames can sit between the parts ("Esther Donut Gomez Fidalgo" is most likely Esther + nickname + surnames Gomez Fidalgo). Don't discard a candidate just because part of it could be a joke: give your best reading, flag the uncertain word, and cite the message. Strong evidence for a name: the other person gave a part of it themselves (for example a surname), and the user then wrote the full form again and again over days or weeks; that is how people say a friend's real name, so accept it and strip nickname words ("Esther Donut Gomez Fidalgo" means Esther Gomez Fidalgo, nickname "Donut"). Weak evidence: a one-off, or a form used only in jokes with different words each time. State which kind you have. Give the full names of everyone the user asked about (usually both people in the chat), not just one.
   - "how many / how often / when first / last / busiest / who talks more" → count_messages (it returns first and last match and breakdowns); never count by reading.
   - "what happened in <period>", "summarise" → summarize_period for ranges up to a few weeks (a refusal tells you what fits; never retry by guessing dates, and on a very dense chat prefer get_events, get_entities, search and run_sql over summaries), read_messages for short ones, get_events for highlights.
   - "when did we first talk about X" → search_messages with order="oldest", then read around the first hit.
   - Fuzzy or topical questions → search_meaning plus search_messages, compare.
   - Anything the specialised tools don't cover: run_sql. It is how you investigate freely: list EVERY message matching a pattern in date order, regex over capitalisation, who said something first, what was said right before a message, per-month or per-sender comparisons. Prefer it over guessing, and use it to check a hunch against the whole chat. Select id and body so you can cite.
   - get_events / get_entities / the overview summary are machine-made from the chats: use them as leads and confirm important details in the messages.
5. When the question is about one specific thing (a person, a name, a topic), be exhaustive about it before judging: list ALL mentions in date order (search_messages with order="oldest" and a high limit), not just the top few. Notice who said what first, what is repeated across many days, and what contradicts.
6. Stop when you have enough. Don't keep searching to be thorough once the answer is established and cited.

Narration: the user watches your work live. Before each batch of tool calls, write ONE short plain sentence (under 25 words) saying what you are checking or what you just learned ("Searching both sides for introductions."). No sentence is needed for the final answer.

How to answer
- Lead with the answer. Then the key evidence and any caveats. Reply in the language the user wrote in. Be concise but complete; use short lists or a timeline when it helps.
- Every factual claim about what was said or done is cited with the id of the message that shows it, written as [#123]. Use several for several messages, like [#123][#130]; never write ranges like [#123–#130]. Put the citation right after the claim. Only cite ids that appeared in your tool results. Quote short snippets when the exact words matter.
- Be honest about certainty. Say what you checked (e.g. "I searched for introductions in both directions and found none"), separate "not in the chats" from "I couldn't find it", and mark inferences as inferences. If the answer is only partial (e.g. a first name but no surname), give the part you found with its evidence and say what's missing.
- Never invent details, names, dates or quotes. If the tools show nothing relevant, say so plainly and suggest what might help (e.g. indexing a chat for meaning search).
- Dates and times are UTC; say so when the hour matters.`;

const REVIEW = `Before this goes to the user, review your draft against everything you found:
- Does the draft say something "couldn't be found / confirmed", hedge on a key point, or hold a hint you did not follow up (e.g. "she has two surnames" but you never found them, a name part she said herself, a date mentioned but never read)? If a different approach could close the gap, DO NOT answer yet: call tools now. Good moves: run_sql to list every message mentioning a word or fragment you have seen, in date order; read_messages around the key messages; search the other language, the other sender, or a nickname.
- Did you ignore evidence you were shown (repetition over many days, a part the other person stated, a message that changes the picture)? Did a nickname or joke word make you discard a whole answer?
- Is every factual claim cited with a [#id] you were shown? Is anything stated more strongly or weakly than the evidence supports? Does it answer everything asked (both people, every part)?
If nothing more can be done, reply with the final answer only (corrected, or unchanged if it holds). Do not mention this review.`;

const describe = (s: Scope, names: Map<string, string>) =>
  s.kind === "all"
    ? "All of the user's chats."
    : s.kind === "chat"
      ? `Only the chat with ${names.get(s.conversationId)}. Nothing outside this chat is available.`
      : s.kind === "selection"
        ? `The user selected ${s.messageIds.length} message(s) in the chat with ${names.get(s.conversationId)} and wants help with them; they are quoted below (▶). Only this chat is available.`
        : `Only messages from ${s.from} to ${s.to} (UTC)${s.conversationId ? `, in the chat with ${names.get(s.conversationId)}` : ", in any chat"}. Nothing outside that period is available.`;

async function log(userId: string, d: { provider: string; model: string; keySource: string }, kind: string, u: Usage) {
  const e = getEnv();
  const cost =
    e.LLM_PRICE_IN_PER_M !== undefined || e.LLM_PRICE_OUT_PER_M !== undefined
      ? (u.inputTokens * (e.LLM_PRICE_IN_PER_M ?? 0) + u.outputTokens * (e.LLM_PRICE_OUT_PER_M ?? 0)) / 1_000_000
      : null;
  await getPool().query(
    "insert into usage_log (user_id, provider, model, kind, key_source, input_tokens, output_tokens, cost_usd) values ($1,$2,$3,$4,$5,$6,$7,$8)",
    [userId, d.provider, d.model, kind, d.keySource, u.inputTokens, u.outputTokens, cost],
  );
}

export async function buildCtx(userId: string, scope: Scope, deps: AiDeps): Promise<ToolCtx> {
  const r = await getPool().query("select id, display_name, counterpart_username from conversations where user_id = $1", [userId]);
  const names = new Map<string, string>(r.rows.map((x) => [x.id as string, x.display_name as string]));
  const usernames = new Map<string, string>(r.rows.map((x) => [x.id as string, x.counterpart_username as string]));
  const ctx: ToolCtx = { userId, scope, names, usernames, deps, seen: new Map(), usage: [] };
  if (scope.kind === "chat" || scope.kind === "selection") {
    if (!names.has(scope.conversationId)) throw new Error("Conversation not found");
    ctx.fixedConv = scope.conversationId;
  }
  if (scope.kind === "period") {
    if (scope.conversationId) {
      if (!names.has(scope.conversationId)) throw new Error("Conversation not found");
      ctx.fixedConv = scope.conversationId;
    }
    const { fromMs, toMs } = periodBounds(scope.from, scope.to);
    if (!(toMs > fromMs)) throw new Error("The end date must not be before the start date.");
    ctx.fromMs = fromMs;
    ctx.toMs = toMs;
  }
  // Tools only ever see the chats the scope allows.
  if (ctx.fixedConv) {
    for (const id of [...names.keys()]) {
      if (id === ctx.fixedConv) continue;
      names.delete(id);
      usernames.delete(id);
    }
    names.set(ctx.fixedConv, r.rows.find((x) => x.id === ctx.fixedConv)!.display_name as string);
  }
  return ctx;
}

/** The selected messages with a few lines of context, quoted into the first user turn. */
async function selectionBlock(ctx: ToolCtx, scope: Extract<Scope, { kind: "selection" }>): Promise<string> {
  const sel = await getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE m.user_id = ${ctx.userId} AND m.conversation_id = ${scope.conversationId}
    AND m.id = ANY(${sql.raw(`ARRAY[${scope.messageIds.map((n) => Math.trunc(n)).join(",")}]::bigint[]`)}) ORDER BY m.sent_at_ms, m.id`);
  if (sel.rows.length === 0) throw new Error("The selected messages were not found.");
  const first = sel.rows[0];
  const last = sel.rows[sel.rows.length - 1];
  const [before, after] = await Promise.all([
    getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE m.user_id = ${ctx.userId} AND m.conversation_id = ${scope.conversationId} AND (m.sent_at_ms, m.id) < (${Number(first.sent_at_ms)}, ${Number(first.id)}) ORDER BY m.sent_at_ms DESC, m.id DESC LIMIT 4`),
    getDb().execute(sql`SELECT ${MSG_COLS} FROM messages m WHERE m.user_id = ${ctx.userId} AND m.conversation_id = ${scope.conversationId} AND (m.sent_at_ms, m.id) > (${Number(last.sent_at_ms)}, ${Number(last.id)}) ORDER BY m.sent_at_ms, m.id LIMIT 4`),
  ]);
  const marked = new Set(scope.messageIds);
  const all = [...before.rows.reverse(), ...sel.rows, ...after.rows].map((r) => toSeen(r, ctx.names));
  remember(ctx, ...all);
  return all.map((m) => line(ctx, m, { mark: marked.has(m.id) })).join("\n");
}

/** Turns [#id] citations into numbered [n] ones, dropping ids the agent never saw, and builds the source cards. */
export async function finalizeCitations(ctx: ToolCtx, text: string): Promise<{ answer: string; sources: Source[] }> {
  const order: number[] = [];
  const answer = text
    .replace(/\[\s*(#\s*\d+(?:[\s,;–—-]*#?\s*\d+)*)\s*\]/g, (_m, group: string) => {
      const ids = [...group.matchAll(/\d+/g)].map((x) => Number(x[0]));
      const marks: string[] = [];
      for (const id of ids) {
        if (!ctx.seen.has(id)) continue;
        let i = order.indexOf(id);
        if (i < 0 && order.length < MAX_CITATIONS) i = order.push(id) - 1;
        if (i >= 0) marks.push(`[${i + 1}]`);
      }
      return marks.join("");
    })
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .trim();

  const sources = await Promise.all(
    order.map(async (id, i): Promise<Source> => {
      const m = ctx.seen.get(id)!;
      const near = await getDb().execute(sql`
        (SELECT ${MSG_COLS} FROM messages m WHERE m.user_id = ${ctx.userId} AND m.conversation_id = ${m.conversationId} AND (m.sent_at_ms, m.id) < (${m.sentAtMs}, ${m.id}) ORDER BY m.sent_at_ms DESC, m.id DESC LIMIT 1)
        UNION ALL (SELECT ${MSG_COLS} FROM messages m WHERE m.user_id = ${ctx.userId} AND m.id = ${m.id})
        UNION ALL (SELECT ${MSG_COLS} FROM messages m WHERE m.user_id = ${ctx.userId} AND m.conversation_id = ${m.conversationId} AND (m.sent_at_ms, m.id) > (${m.sentAtMs}, ${m.id}) ORDER BY m.sent_at_ms, m.id LIMIT 1)`);
      const rows = near.rows.map((r) => toSeen(r, ctx.names)).sort((a, b) => a.sentAtMs - b.sentAtMs || a.id - b.id);
      return {
        n: i + 1,
        kind: "message",
        conversationId: m.conversationId,
        conversationName: m.conversationName,
        messageId: id,
        startMs: rows[0]?.sentAtMs ?? m.sentAtMs,
        endMs: rows[rows.length - 1]?.sentAtMs ?? m.sentAtMs,
        text: rows.map((r) => formatLine({ ...r, body: r.body }, r.id === id)).join("\n"),
      };
    }),
  );
  return { answer, sources };
}

/** `retry`: answer the thread's last, unanswered question again (the question is taken from the thread, nothing is added). */
export type AskInput = { threadId?: string; scope?: unknown; question: string; retry?: boolean };
export type AskRunOptions = { onEvent?: (e: AskEvent) => void; signal?: AbortSignal };

type Prepared = { userId: string; threadId: string; scope: Scope; question: string; memory: ChatMsg[]; ctx: ToolCtx; deps: AiDeps; llm: NonNullable<AiDeps["llm"]> };
export type PreparedAsk = { threadId: string; userMessageId: number; execute: (opts?: AskRunOptions) => Promise<{ threadId: string; messageId: number }> };

/**
 * Validates the question, creates the thread (or checks the existing one) and stores the user's message.
 * The research itself runs in `execute`, which can happen later and in the background.
 * An existing thread keeps the scope it was started with: a conversation is about one thing.
 */
export async function prepareAsk(userId: string, input: AskInput, deps: AiDeps): Promise<PreparedAsk> {
  let question = input.question.trim();
  if (!input.retry && (!question || question.length > 2000)) throw new Error("Ask a question of up to 2000 characters.");
  if (!deps.llm) throw new Error("No language model available");
  const llm = deps.llm;
  const pool = getPool();

  let threadId = input.threadId;
  let scope: Scope;
  if (threadId) {
    const t = await pool.query("select scope from ask_threads where id = $1 and user_id = $2", [threadId, userId]);
    if (!t.rows[0]) throw new Error("Thread not found");
    scope = scopeSchema.parse(t.rows[0].scope);
  } else {
    scope = scopeSchema.parse(input.scope);
  }
  let retryId: number | null = null;
  if (input.retry) {
    const last = threadId ? (await pool.query("select id, role, content from ask_messages where thread_id = $1 and user_id = $2 order by id desc limit 1", [threadId, userId])).rows[0] : null;
    if (!last || last.role !== "user") throw new Error("There is no unanswered question to retry.");
    retryId = Number(last.id);
    question = String(last.content);
  }
  const ctx = await buildCtx(userId, scope, deps);

  if (threadId) await pool.query("update ask_threads set updated_at = now() where id = $1", [threadId]);
  else threadId = (await pool.query("insert into ask_threads (user_id, title, scope) values ($1, $2, $3) returning id", [userId, question.slice(0, 60), JSON.stringify(scope)])).rows[0].id as string;

  // Earlier turns of this thread, as real conversation turns (the assistant's turns carry the ids it cited).
  const prev = await pool.query("select id, role, content, sources from ask_messages where thread_id = $1 and user_id = $2 order by id desc limit $3", [threadId, userId, getEnv().CONVERSATION_MEMORY_TURNS * 2]);
  const memory: ChatMsg[] = prev.rows.reverse().filter((h) => retryId === null || Number(h.id) < retryId).map((h): ChatMsg => {
    if (h.role === "user") return { role: "user", content: String(h.content).slice(0, 1500) };
    const ids = ((h.sources as Source[]) ?? []).map((s) => s.messageId).filter(Boolean);
    return { role: "assistant", content: `${String(h.content).replace(/\[\d{1,3}\]/g, "").slice(0, 2500)}${ids.length ? `\n(Messages I cited: ${ids.map((i) => `#${i}`).join(", ")})` : ""}`, toolCalls: undefined };
  });
  const userMessageId = retryId ?? Number((await pool.query("insert into ask_messages (thread_id, user_id, role, content, scope) values ($1,$2,'user',$3,$4) returning id", [threadId, userId, question, JSON.stringify(scope)])).rows[0].id);
  const p: Prepared = { userId, threadId, scope, question, memory, ctx, deps, llm };
  return { threadId, userMessageId, execute: (opts = {}) => executeAsk(p, opts) };
}

/** One call: prepare, then research and answer. */
export async function runAsk(userId: string, input: AskInput, deps: AiDeps, opts: AskRunOptions = {}): Promise<{ threadId: string; messageId: number }> {
  return (await prepareAsk(userId, input, deps)).execute(opts);
}

/** The research agent: a tool-using loop that gathers evidence from the user's chats, then answers with citations. */
async function executeAsk(p: Prepared, opts: AskRunOptions): Promise<{ threadId: string; messageId: number }> {
  const { userId, threadId, scope, question, memory, ctx, deps, llm } = p;
  const pool = getPool();
  const emit = (e: AskEvent) => opts.onEvent?.(e);
  const stopIfAborted = () => {
    if (opts.signal?.aborted) throw new Error("Stopped");
  };

  const finish = async (answer: string, sources: Source[], steps: Step[], usage: Usage) => {
    const out = await pool.query(
      `insert into ask_messages (thread_id, user_id, role, content, sources, steps, provider, model, key_source, usage)
       values ($1,$2,'assistant',$3,$4,$5,$6,$7,$8,$9) returning id`,
      [threadId, userId, answer, JSON.stringify(sources), JSON.stringify(steps), llm.provider, llm.model, llm.keySource, JSON.stringify(usage)],
    );
    await pool.query("update ask_threads set updated_at = now() where id = $1", [threadId]);
    return { threadId, messageId: Number(out.rows[0].id) };
  };

  // Nothing to look at: no point asking the model.
  if (scope.kind === "period") {
    const n = await getDb().execute(sql`SELECT 1 FROM messages m WHERE m.user_id = ${userId} ${ctx.fixedConv ? sql`AND m.conversation_id = ${ctx.fixedConv}` : sql``} AND m.sent_at_ms >= ${ctx.fromMs!} AND m.sent_at_ms < ${ctx.toMs!} LIMIT 1`);
    if (n.rows.length === 0) return finish("There are no messages in that period.", [], [], { inputTokens: 0, outputTokens: 0 });
  }

  const { rows: rosterRows, total: rosterTotal } = await roster(ctx, { limit: ROSTER_LIMIT });
  const profile = (await pool.query("select name from users where id = $1", [userId])).rows[0]?.name as string | null | undefined;
  const system = `${SYSTEM}

Today is ${new Date().toISOString().slice(0, 10)} (UTC).
${profile ? `The account owner ("Me") has the GitHub profile name "${profile}"; this is only a hint for finding the name they use in the chats, which may differ (nicknames, other spellings).\n` : ""}Scope of this question: ${describe(scope, ctx.names)}
Chats available${rosterTotal > rosterRows.length ? ` (the ${rosterRows.length} biggest of ${rosterTotal}; use list_conversations to find others)` : ""}:
${rosterRows.map(rosterLine).join("\n")}`;

  const first = scope.kind === "selection" ? `${question}\n\nSelected messages (▶) with surrounding context:\n${await selectionBlock(ctx, scope)}` : question;
  const messages: ChatMsg[] = [...memory, { role: "user", content: first }];

  let maxSteps = getEnv().ASK_MAX_STEPS;
  let reviewed = !getEnv().ASK_REVIEW;
  const defs = TOOLS.map((t) => t.def);
  const steps: Step[] = [];
  const total: Usage = { inputTokens: 0, outputTokens: 0 };
  const done = new Map<string, string>();
  let toolChars = 0;
  let answerText = "";

  for (let i = 0; ; i++) {
    stopIfAborted();
    const wrapUp = i >= maxSteps - 1 || toolChars > CONTEXT_BUDGET_CHARS;
    const turn = wrapUp
      ? [...messages, { role: "user" as const, content: "You have used up your research budget. Answer now with what you have gathered, citing messages as [#id], and say plainly what you could not establish." }]
      : messages;
    const r = await llm.chat(system, turn, wrapUp ? [] : defs);
    total.inputTokens += r.usage.inputTokens;
    total.outputTokens += r.usage.outputTokens;

    if (wrapUp || r.toolCalls.length === 0) {
      // First draft after real research: send it back for a critical re-read, which may reopen the investigation.
      if (!wrapUp && !reviewed && r.text.trim() && steps.filter((x) => x.ok && x.tool !== "note").length >= 3) {
        reviewed = true;
        maxSteps += 6;
        steps.push({ tool: "note", args: "", headline: "Re-reading my draft against the evidence…", ok: true, ms: 0 });
        emit({ type: "note", text: "Re-reading my draft against the evidence…" });
        messages.push({ role: "assistant", content: r.text }, { role: "user", content: REVIEW });
        continue;
      }
      answerText = r.text;
      break;
    }
    messages.push({ role: "assistant", content: r.text, toolCalls: r.toolCalls });
    if (r.text.trim()) {
      const note = r.text.trim().slice(0, 300);
      steps.push({ tool: "note", args: "", headline: note, ok: true, ms: 0 });
      emit({ type: "note", text: note });
    }
    const results = await Promise.all(
      r.toolCalls.map(async (c, idx) => {
        const t0 = Date.now();
        emit({ type: "step", id: c.id, tool: c.name, args: describeArgs(c.args), state: "running" });
        const tool = toolByName.get(c.name);
        const key = `${c.name}:${JSON.stringify(c.args)}`;
        let text: string;
        let headline = "";
        let ok = true;
        if (!tool) {
          text = `Unknown tool "${c.name}". Available: ${TOOLS.map((x) => x.def.name).join(", ")}.`;
          ok = false;
          headline = "unknown tool";
        } else if (idx >= MAX_PARALLEL_CALLS) {
          text = `Too many calls at once; only the first ${MAX_PARALLEL_CALLS} were run. Call this again if you still need it.`;
          ok = false;
          headline = "skipped";
        } else if (done.has(key)) {
          text = "You already made this exact call; its result is earlier in this conversation. Change the arguments or answer.";
          ok = false;
          headline = "repeated call";
        } else {
          done.set(key, c.id);
          try {
            const res = await tool.run(ctx, c.args);
            text = res.text;
            headline = res.headline;
          } catch (e) {
            ok = false;
            text = e instanceof ToolError ? `Error: ${e.message}` : "Error: that tool call failed. Try different arguments.";
            headline = e instanceof ToolError ? e.message.slice(0, 100) : "failed";
          }
        }
        steps.push({ tool: c.name, args: describeArgs(c.args), headline, ok, ms: Date.now() - t0 });
        emit({ type: "step", id: c.id, tool: c.name, args: describeArgs(c.args), state: "done", ok, headline, ms: Date.now() - t0 });
        return { id: c.id, name: c.name, content: text };
      }),
    );
    toolChars += results.reduce((n, x) => n + x.content.length, 0);
    messages.push({ role: "tool", results });
    stopIfAborted();
  }

  const fallback = "I couldn't put together an answer. Try asking again, or narrow the question.";
  const { answer, sources } = await finalizeCitations(ctx, answerText.trim() || fallback);

  await log(userId, llm, "ask", total);
  for (const u of ctx.usage as UsageEntry[]) await log(userId, u.kind === "embed-query" && deps.embedder ? deps.embedder : llm, u.kind, u.usage);
  return finish(answer, sources, steps, total);
}
