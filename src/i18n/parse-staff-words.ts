import compile from "@eloqnt/icu-minify/compile";
import type { StaffWord, StaffWords } from "./staff-words-context";

type Section = { [key: string]: string | Section };

const parsed = new Map<string, StaffWord>();

function parse(message: string): StaffWord {
  const known = parsed.get(message);
  if (known !== undefined) return known;
  // The compiler builds prototype-less objects, which React refuses to send to a client component.
  const word = structuredClone(compile(message));
  parsed.set(message, word);
  return word;
}

/** Parses each message once per server, so a page ships neither the parser nor its 12 KB. */
export function parseStaffWords(section: Section): StaffWords {
  return Object.fromEntries(
    Object.entries(section).map(([key, value]) => [
      key,
      typeof value === "string" ? parse(value) : parseStaffWords(value),
    ]),
  );
}
