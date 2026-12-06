export type ParsedQuery = { terms: string[]; exclude: string[] };

const MAX_TERMS = 8;
// Sentence punctuation around a word is dropped; symbols that may be the point of the search (%, _, #, @ …) are kept.
const edge = /^[.,;:!?()[\]{}"'“”‘’¿¡]+|[.,;:!?()[\]{}"'“”‘’¿¡]+$/gu;

/**
 * Search box syntax:  word word  → every word must appear (anywhere in a word, so "hab" finds "hablar")
 *                     "exact phrase"  → that phrase, spaces included
 *                     -word  or  -"phrase"  → must NOT appear
 */
export function parseQuery(q: string): ParsedQuery {
  const terms: string[] = [];
  const exclude: string[] = [];
  for (const m of q.matchAll(/(-?)"([^"]+)"|(-?)(\S+)/g)) {
    const neg = (m[1] || m[3]) === "-";
    const raw = (m[2] ?? m[4] ?? "").replace(/\s+/g, " ").trim();
    const t = m[2] !== undefined ? raw : raw.replace(edge, "");
    if (!t) continue;
    (neg ? exclude : terms).push(t);
  }
  return { terms: [...new Set(terms)].slice(0, MAX_TERMS), exclude: [...new Set(exclude)].slice(0, MAX_TERMS) };
}

const STOP = new Set(
  (
    "the and for are but not you your with that this from have has had was were what when where which who whom how why did does doing done can could would should will shall about into over after before than then them they their there here been being just like some any all out our its it's i'm you're don't " +
    "que qué como cómo cuando cuándo donde dónde quien quién cual cuál por para con una uno unos unas los las del les mis tus sus mas más pero porque pues muy ese esa eso esto esta este son fue era soy eres hay"
  ).split(" "),
);

/** Content words from a natural-language question, for matching messages that contain ANY of them. Quoted phrases are kept whole. */
export function extractKeywords(question: string): string[] {
  const out: string[] = [];
  for (const m of question.matchAll(/"([^"]+)"/g)) out.push(m[1].trim());
  const rest = question.replace(/"[^"]+"/g, " ");
  for (const m of rest.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)) {
    const w = m[0].replace(/['’-]+$/, "");
    if (w.length >= 3 && !STOP.has(w.toLowerCase())) out.push(w);
  }
  return [...new Set(out.map((w) => w.toLowerCase()))].slice(0, MAX_TERMS);
}
