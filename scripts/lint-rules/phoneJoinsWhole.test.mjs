import { describe, expect, it } from "vitest";

import { lintFixtures } from "./lint-fixtures.mjs";

const RULE = "phoneJoinsWhole";

/** Each case is its own file, so a refusal names the case that raised it. */
function verdicts(cases) {
  const files = Object.fromEntries(
    cases.map(([name, body], index) => [
      name.startsWith("src/") ? name : `src/components/case-${index}.tsx`,
      `import { displayStoredPhone } from "@/lib/people/forgiving-fields";\n${body}\n`,
    ]),
  );
  const { diagnostics, errored } = lintFixtures(files);
  expect(errored).toEqual([]);
  const paths = Object.keys(files);
  return cases.map(([name], index) => [
    name,
    diagnostics.filter((d) => d.rule === RULE && d.file === paths[index]).map((d) => d.line),
  ]);
}

describe(RULE, () => {
  it("refuses a stored number read with plain spaces inside a list", () => {
    const cases = [
      [
        "a contact line",
        'export const l = (p) => [p.email, displayStoredPhone(p.phone)].join(" · ");',
      ],
      [
        "inside a function declaration",
        "export function line(p) {\n  return [\n    p.name,\n    displayStoredPhone(p.phone),\n  ].filter(Boolean);\n}",
      ],
      [
        "wrapped in a call",
        "export const l = (p) => [p.name, String(displayStoredPhone(p.phone))];",
      ],
      [
        "behind a condition",
        "export const l = (p) => [p.name, p.phone ? displayStoredPhone(p.phone) : null];",
      ],
      ["as JSX", 'export const l = (p) => [<span key="p">{displayStoredPhone(p.phone)}</span>];'],
      [
        "through a namespace",
        "export const l = (f, p) => [p.name, f.displayStoredPhone(p.phone)];",
      ],
      ["as a computed key", "export const l = (m, p) => m[displayStoredPhone(p.phone)];"],
      ["after a nested list", "export const l = (p) => [[p.name], displayStoredPhone(p.phone)];"],
      ["src/app/x/page.ts", "export const l = (p) => [p.email, displayStoredPhone(p.phone)];"],
    ];
    for (const [name, lines] of verdicts(cases)) expect(lines, name).toHaveLength(1);
  });

  it("leaves a number that stands alone, the whole reading, and other trees alone", () => {
    const cases = [
      ["alone in JSX", "export const P = ({ p }) => <p>{displayStoredPhone(p.phone)}</p>;"],
      ["an SMS body", "export const s = (p) => `Call ${displayStoredPhone(p.phone)}`;"],
      ["the whole reading", "export const l = (p) => [p.email, displayStoredPhoneWhole(p.phone)];"],
      [
        "a list beside the call",
        "export const l = (p) => ({ a: [p.name], b: displayStoredPhone(p.phone) });",
      ],
      ["a comment", "// [p.email, displayStoredPhone(p.phone)]\nexport const x = 1;"],
      ["src/components/x.test.tsx", "export const l = (p) => [displayStoredPhone(p.phone)];"],
      ["src/lib/x.ts", "export const l = (p) => [displayStoredPhone(p.phone)];"],
      ["src/features/x.tsx", "export const l = (p) => [displayStoredPhone(p.phone)];"],
    ];
    for (const [name, lines] of verdicts(cases)) expect(lines, name).toEqual([]);
  });
});
