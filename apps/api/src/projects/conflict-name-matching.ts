/**
 * ADR-081 (F2): deterministic name normalization and candidate matching for
 * conflict checks. It only proposes candidates; a person decides.
 */

const diacritics = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/gu;
const letterFolds: Array<[RegExp, string]> = [
  [/[أإآٱ]/gu, "ا"],
  [/ى/gu, "ي"],
  [/ئ/gu, "ي"],
  [/ؤ/gu, "و"],
  [/ة/gu, "ه"],
];
const arabicIndicDigits = /[\u0660-\u0669\u06F0-\u06F9]/gu;
// Words that say what kind of body a name is, not which one.
const genericWords = new Set([
  "شركه", "موسسه", "مكتب", "مجموعه", "مصنع", "مركز", "جمعيه", "ذات", "مسووليه", "محدوده", "مساهمه", "شخص", "واحد",
  "company", "co", "corp", "corporation", "inc", "llc", "ltd", "limited", "est", "establishment", "group", "the", "and",
]);

/** Folds spelling variants so the same name compares equal. */
export function normalizeConflictName(value: string) {
  let text = value.normalize("NFKC").toLowerCase().replace(diacritics, "").replace(/\u0640/gu, "");
  for (const [pattern, replacement] of letterFolds) text = text.replace(pattern, replacement);
  text = text.replace(arabicIndicDigits, (digit) => String((digit.codePointAt(0)! - (digit >= "\u06F0" ? 0x06F0 : 0x0660))));
  return text.replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/gu, " ");
}

export type ConflictMatchKind = "EXACT" | "CONTAINS";

/**
 * Two normalized names are candidates when they are equal, or when every word of
 * the shorter one appears in order inside the longer one. A shorter name made only
 * of generic words, or under four letters, never matches by containment.
 */
export function matchConflictNames(searched: string, candidate: string): ConflictMatchKind | null {
  if (!searched || !candidate) return null;
  if (searched === candidate) return "EXACT";
  const [shorter, longer] = searched.length <= candidate.length ? [searched, candidate] : [candidate, searched];
  const short = shorter.split(" ");
  if (shorter.replace(/ /gu, "").length < 4 || short.every((word) => genericWords.has(word))) return null;
  const long = longer.split(" ");
  for (let start = 0; start + short.length <= long.length; start += 1) {
    if (short.every((word, offset) => long[start + offset] === word)) return "CONTAINS";
  }
  return null;
}
