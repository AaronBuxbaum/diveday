import { createTranslator } from "next-intl";
import { describe, expect, it } from "vitest";
import { parseStaffWords } from "./parse-staff-words";
import { STAFF_MESSAGES, staffMessagesFor, staffTranslator } from "./staff-messages";
import { staffWordsTranslator } from "./staff-words";

const ZONE = "America/New_York";
const clientWords = (locale: string) =>
  staffWordsTranslator(locale, ZONE, parseStaffWords(staffMessagesFor(locale)));

type Tree = { [key: string]: string | Tree };

function messages(tree: Tree, prefix = ""): [string, string][] {
  return Object.entries(tree).flatMap(([name, value]) =>
    typeof value === "string"
      ? [[prefix + name, value] satisfies [string, string]]
      : messages(value, `${prefix}${name}.`),
  );
}

/** Every argument named anywhere in a message, each given a value its own type accepts. */
function valuesFor(message: string, count: number) {
  const names = [...message.matchAll(/\{\s*(\w+)\s*(?:,\s*(\w+))?/g)];
  const counted = new Set(
    names.filter(([, , type]) => type === "plural" || type === "number").map(([, name]) => name),
  );
  return Object.fromEntries(names.map(([, name]) => [name, counted.has(name) ? count : "x"]));
}

describe("the staff words a client component reads", () => {
  it.each(["en-US", "es-ES"] as const)(
    "read exactly as the server words them, for every %s message without tags",
    (locale) => {
      const client = clientWords(locale);
      const said = messages(STAFF_MESSAGES[locale])
        .filter(([, message]) => !/<\w+>/.test(message))
        .flatMap(([key, message]) => {
          const server = createTranslator({ locale, messages: { word: message } });
          return [0, 1, 2, 1234].map((count) => {
            const values = valuesFor(message, count);
            return { key, server: server("word", values), client: client(key, values) };
          });
        });
      expect(said.length).toBeGreaterThan(10_000);
      expect(said.filter((word) => word.client !== word.server)).toEqual([]);
    },
  );

  it("give back a plain template for a component that fills its own", () => {
    const key = "shared.forgiving.typedAs";
    expect(clientWords("en-US").raw(key)).toBe(staffTranslator("en-US").raw(key));
  });

  it("refuse a key the provider does not carry", () => {
    const t = staffWordsTranslator("en-US", ZONE, {});
    expect(t.has("schedule.builder.cancel")).toBe(false);
    expect(() => t("schedule.builder.cancel")).toThrow(/carries no "schedule.builder.cancel"/);
  });

  it("refuse a message whose value is missing", () => {
    const t = staffWordsTranslator("en-US", ZONE, parseStaffWords({ hello: "Hello {name}" }));
    expect(() => t("hello")).toThrow(/name/);
  });
});
