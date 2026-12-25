import { foldText, hasWords, TRAINER_WORDS } from "./wording";

/**
 * Labels a page may print before a diver's given names or family name, folded:
 * the same labels the extension's DiveChek excerpt keeps (`excerptAroundName`
 * in `extension/excerpt.js`). A label says which part of the name its line holds.
 */
export const NAME_PART_LABELS = {
  given: ["first name", "given name", "forename", "nombre"],
  family: ["last name", "family name", "surname", "apellido", "apellidos"],
} as const;
/** The most words besides the diver's own first or last name a split line may hold. */
export const SPLIT_NAME_EXTRA_WORDS = 3;

type NamePart = { part: "given" | "family"; words: string[]; rawValue: string };

/** A line made of one name label and the words after it, as written and folded. */
function labelledNamePart(raw: string, folded: string): NamePart | null {
  for (const part of ["given", "family"] as const) {
    for (const label of NAME_PART_LABELS[part]) {
      if (!folded.startsWith(`${label} `)) continue;
      // The raw tokens after the label's words, so the name keeps its accents.
      const labelWords = label.split(" ").length;
      const tokens = raw.split(" ").filter(Boolean);
      let consumed = 0;
      let at = 0;
      while (at < tokens.length && consumed < labelWords) {
        consumed += foldText(tokens[at] ?? "")
          .split(" ")
          .filter(Boolean).length;
        at += 1;
      }
      // A token that holds both the label's end and the name ("Name:Lena") is not read.
      if (consumed !== labelWords) return null;
      return {
        part,
        words: folded.slice(label.length + 1).split(" "),
        rawValue: tokens.slice(at).join(" "),
      };
    }
  }
  return null;
}

/**
 * **A diver's name split over two adjacent labelled lines** ("First name:
 * Lena" over "Last name: Ortiz", either order), read as one name line, given
 * names first. Returns, for a line index, that name when a pair starting
 * there is the diver's, else null.
 *
 * Labelled name lines are paired **top to bottom, once**: the first two
 * adjacent lines with different labels are a pair, then the next two after
 * them, so one record's family line never pairs with the next record's given
 * line ("Surname: Lee / Given name: Lena / Surname: Ortiz / Given name: Mark"
 * is Lena Lee and Mark Ortiz, never Lena Ortiz). A pair with a stray labelled
 * name line straight above or below it is refused: which line belongs to whom
 * is a person's call.
 *
 * Narrow on purpose: each line is one label and only a name, the given line
 * starts with the diver's first name and the family line ends with their last
 * (hyphenated names read as they do on one line), a few middle names or
 * particles at most, no digit, and no word a rating, limit or trainer's title
 * could be.
 *
 * `excerptAroundName` in `extension/excerpt.js` reads pairs the same way, so the
 * DiveChek excerpt judges as the whole page does: a change here is a change
 * there, held by `agency-check.fuzz.test.ts`.
 */
export function splitNamesOf(
  rawLines: readonly string[],
  lines: readonly string[],
  diver: { first: string; last: string; nameIsRating: (folded: string) => boolean },
): (index: number) => { raw: string; folded: string } | null {
  const parts = lines.map((line, index) => labelledNamePart(rawLines[index] ?? "", line));
  const pairStarts = new Set<number>();
  const paired = new Set<number>();
  for (let index = 0; index + 1 < parts.length; ) {
    const a = parts[index];
    const b = parts[index + 1];
    if (a && b && a.part !== b.part) {
      pairStarts.add(index);
      paired.add(index);
      paired.add(index + 1);
      index += 2;
    } else {
      index += 1;
    }
  }
  const stray = (index: number) => parts[index] != null && !paired.has(index);
  const firstWords = diver.first.split(" ");
  const lastWords = diver.last.split(" ");
  return (index) => {
    if (!pairStarts.has(index) || stray(index - 1) || stray(index + 2)) return null;
    const a = parts[index];
    const b = parts[index + 1];
    if (!a || !b) return null;
    const given = a.part === "given" ? a : b;
    const family = a.part === "given" ? b : a;
    if (
      given.words.slice(0, firstWords.length).join(" ") !== diver.first ||
      family.words.slice(-lastWords.length).join(" ") !== diver.last
    ) {
      return null;
    }
    if (
      given.words.length > firstWords.length + SPLIT_NAME_EXTRA_WORDS ||
      family.words.length > lastWords.length + SPLIT_NAME_EXTRA_WORDS
    ) {
      return null;
    }
    const folded = `${given.words.join(" ")} ${family.words.join(" ")}`;
    if (/\p{N}/u.test(folded) || diver.nameIsRating(folded)) return null;
    if (TRAINER_WORDS.some((word) => hasWords(folded, word))) return null;
    return { raw: `${given.rawValue} ${family.rawValue}`, folded };
  };
}

/**
 * A folded name line without "jr" or "junior" straight after the diver's last
 * name ("Robert Smith Jr."), unless a level's words follow it.
 */
export function withoutNameSuffix(
  line: string,
  last: string,
  levelWording: readonly string[],
): string {
  let out = ` ${line} `;
  for (const suffix of ["jr", "junior"]) {
    const at = out.indexOf(` ${last} ${suffix} `);
    if (at < 0) continue;
    const after = out.slice(at + last.length + suffix.length + 3);
    if (levelWording.some((phrase) => ` ${after}`.startsWith(` ${phrase} `))) continue;
    out = `${out.slice(0, at)} ${last} ${after}`;
  }
  return out.replace(/ +/g, " ").trim();
}
