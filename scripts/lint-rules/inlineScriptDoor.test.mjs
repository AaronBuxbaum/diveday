import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/s/[shopSlug]/page.tsx";
const IMPORT = 'import { InlineScript } from "@/components/InlineScript";';
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "inlineScriptDoor");

describe("inlineScriptDoor", () => {
  it.each([
    ["an import", IMPORT],
    ["one spelling the extension", 'import { InlineScript } from "@/components/InlineScript.tsx";'],
    ["a relative one", 'import { InlineScript as S } from "./InlineScript";'],
    ["a re-export", 'export { InlineScript } from "@/components/InlineScript";'],
    ["a dynamic import", 'const door = await import("@/components/InlineScript");'],
  ])("refuses %s in a page", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each(["src/app/layout.tsx", "src/components/JsonLd.tsx"])("leaves %s alone", (file) => {
    expect(lint(IMPORT, file)).toEqual([]);
  });

  it("leaves JsonLd, the door for structured data, alone", () => {
    expect(lint('import { JsonLd } from "@/components/JsonLd";')).toEqual([]);
  });
});
