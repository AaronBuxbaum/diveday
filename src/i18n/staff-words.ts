import format, { type FormatOptions, type FormatValues } from "@eloqnt/icu-minify/format";
import { cachedFormatter, cachedPluralRules } from "@/lib/time/intl-cache";
import { translatorOnError } from "./on-error";
import type { StaffWord, StaffWords } from "./staff-words-context";

const FORMATTERS: FormatOptions["formatters"] = {
  getDateTimeFormat: (locale, options) =>
    cachedFormatter("date", Intl.DateTimeFormat, String(locale), options),
  getNumberFormat: (locale, options) =>
    cachedFormatter("number", Intl.NumberFormat, String(locale), options),
  getPluralRules: (locale) => cachedPluralRules(String(locale)),
};

function isWord(found: StaffWord | StaffWords | undefined): found is StaffWord {
  return typeof found === "string" || Array.isArray(found);
}

function wordAt(words: StaffWords, key: string): StaffWord | undefined {
  let found: StaffWord | StaffWords | undefined = words;
  for (const name of key.split(".")) {
    if (found === undefined || isWord(found)) return undefined;
    found = found[name];
  }
  return isWord(found) ? found : undefined;
}

/** The `{name}` template back again, for a shared component that fills its own (`src/i18n/fill.ts`). */
function template(word: StaffWord): string {
  if (typeof word === "string") return word;
  return word
    .map((part) => {
      if (typeof part === "string") return part;
      if (Array.isArray(part) && part.length === 1) return `{${part[0]}}`;
      throw new Error("only a message of plain {name} arguments has a template");
    })
    .join("");
}

function serverOnly(key: string, ..._values: unknown[]): string {
  throw new Error(`"${key}" carries markup: word it in a Server Component with staffTranslator`);
}

/**
 * `staffTranslator` over words the server already parsed. A key or a value it cannot use follows
 * `translatorOnError`: it throws outside production, where the key is drawn instead.
 */
export function staffWordsTranslator(locale: string, timeZone: string, words: StaffWords) {
  const options: FormatOptions = { formatters: FORMATTERS, timeZone };
  function word<T>(key: string, use: (found: StaffWord) => T): T | string {
    try {
      const found = wordAt(words, key);
      if (found === undefined) throw new Error(`the staff provider carries no "${key}"`);
      return use(found);
    } catch (error) {
      translatorOnError(error);
      return key;
    }
  }
  const text = (key: string, values?: FormatValues<string>, _formats?: unknown) =>
    word(key, (found) => {
      const drawn = format<string>(found, locale, values, options);
      return Array.isArray(drawn) ? drawn.join("") : drawn;
    });
  return Object.assign(text, {
    raw: (key: string) => word(key, template),
    has: (key: string) => wordAt(words, key) !== undefined,
    rich: serverOnly,
    markup: serverOnly,
  });
}
