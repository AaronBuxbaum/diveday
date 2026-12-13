import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/app/(marketing)/privacy/page.tsx";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "marketingEyebrow");
const EYEBROW = "font-semibold tracking-widest text-primary uppercase";

describe("marketingEyebrow", () => {
  it.each([
    ["a className string", `export const P = () => <p className="text-xs ${EYEBROW}">Legal</p>;`],
    ["a constant", `export const EYEBROW = "text-sm ${EYEBROW}";`],
    ["a template", `export const c = (size: string) => \`\${size} ${EYEBROW}\`;`],
  ])("refuses %s", (_name, body) => {
    expect(lint(body).length).toBe(1);
  });

  it("refuses it in a component file and in a test file alike", () => {
    const body = `export const c = "${EYEBROW}";`;
    expect(lint(body, "src/components/LegalDocument.tsx").length).toBe(1);
    expect(lint(body, "src/components/LegalDocument.test.tsx").length).toBe(1);
  });

  it("names MARKETING_EYEBROW_CLASS in its message", () => {
    const { diagnostics } = lintFixtures({ [FILE]: `export const c = "${EYEBROW}";\n` });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "marketingEyebrow");
    expect(refusal?.message).toContain("MARKETING_EYEBROW_CLASS");
  });

  it.each([
    [
      "the shared class",
      "export const P = () => <p className={MARKETING_EYEBROW_CLASS}>Legal</p>;",
    ],
    [
      "a different eyebrow",
      'export const c = "font-semibold tracking-wide text-primary uppercase";',
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves typography.ts, its one home, alone", () => {
    expect(
      lint(`export const c = "text-sm ${EYEBROW}";`, "src/components/ui/typography.ts"),
    ).toEqual([]);
  });
});
