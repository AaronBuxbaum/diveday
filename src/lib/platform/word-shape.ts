import { z } from "zod";

/**
 * A word from a closed list, checked only as text: a word a newer release added to the list is
 * still accepted, for a write that must never be refused.
 */
export function wordOf<Word extends string>() {
  return z.custom<Word>((value) => typeof value === "string");
}
