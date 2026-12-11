import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const lint = (file, body) => refusals({ [file]: `${body}\n` }, "noRestrictedImports");
const NOT_FOUND =
  'import { notFound } from "next/navigation";\nexport default function Page() { notFound(); }';

describe("notFound under the capability routes", () => {
  it.each([
    "src/app/(token)/new-thing/[token]/page.tsx",
    "src/app/(token)/ready/[token]/forms/page.tsx",
    "src/app/(token)/new-thing/[token]/_lib/load.ts",
    "src/app/(token)/_group/helper.ts",
  ])("refuses notFound in %s", (file) => {
    expect(lint(file, NOT_FOUND)).toEqual([`${file}:1`]);
  });

  it("refuses a renamed import too", () => {
    const file = "src/app/(token)/new-thing/[token]/page.tsx";
    expect(lint(file, 'import { notFound as gone } from "next/navigation";\ngone();')).toEqual([
      `${file}:1`,
    ]);
  });

  it("names the expired-link card in its message", () => {
    const file = "src/app/(token)/new-thing/[token]/page.tsx";
    const { diagnostics } = lintFixtures({ [file]: `${NOT_FOUND}\n` });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "noRestrictedImports");
    expect(refusal?.message).toMatch(/expired-link card/);
  });

  it.each([
    [
      "a redirect in a capability page",
      "src/app/(token)/new-thing/[token]/page.tsx",
      'import { redirect } from "next/navigation";\nredirect("/");',
    ],
    ["a test mocking notFound", "src/app/(token)/new-thing/[token]/page.test.ts", NOT_FOUND],
    ["notFound outside the capability routes", "src/app/s/[shopSlug]/page.tsx", NOT_FOUND],
  ])("accepts %s", (_name, file, body) => {
    expect(lint(file, body)).toEqual([]);
  });

  it("keeps the phone-metadata refusal in capability routes", () => {
    const file = "src/app/(token)/new-thing/[token]/page.tsx";
    expect(
      lint(file, 'import { parsePhoneNumber } from "libphonenumber-js";\nparsePhoneNumber("1");'),
    ).toEqual([`${file}:1`]);
  });
});
