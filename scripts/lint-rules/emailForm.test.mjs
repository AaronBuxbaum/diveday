import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/people/divers/store.ts";
const lint = (body, file = FILE) =>
  refusals({ [file]: `export const f = (email, row, text) =>\n  ${body};\n` }, "emailForm");

describe("emailForm", () => {
  it.each([
    "email.toLowerCase()",
    "email.trim().toLowerCase()",
    "email?.trim().toLowerCase()",
    "row.guardianEmail?.toLowerCase()",
    "row.email.toLowerCase().trim()",
    "email.toLocaleLowerCase()",
    '(row.email ?? "").toLowerCase()',
    'text(row, "leaderEmail").toLowerCase()',
    "[row].map((one) => one.email.toLowerCase())",
  ])("refuses %s", (body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it.each(["row.fullName.toLowerCase()", "email.toUpperCase()", "text(email.trim())"])(
    "leaves %s alone",
    (body) => {
      expect(lint(body)).toEqual([]);
    },
  );

  it("holds the shared test helpers", () => {
    expect(lint("email.toLowerCase()", "src/test/shop-facts/take-payments.ts")).toHaveLength(1);
  });

  it.each(["src/lib/people/email.ts", "src/features/people/divers/store.test.ts"])(
    "leaves %s alone",
    (file) => {
      expect(lint("email.toLowerCase()", file)).toEqual([]);
    },
  );

  it("takes an exception that says why", () => {
    const why = "// biome-ignore lint/plugin/emailForm: a header name, not an address";
    expect(lint(`${why}\n  email.toLowerCase()`)).toEqual([]);
  });
});
