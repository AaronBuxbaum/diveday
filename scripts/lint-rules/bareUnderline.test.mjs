import { describe, expect, it } from "vitest";

import { lintFixtures } from "./lint-fixtures.mjs";

const RULE = "bareUnderline";
const REFUSED = {
  "src/app/(marketing)/privacy/page.tsx":
    'export default function Page() {\n  return <a className="underline" href="mailto:x">x</a>;\n}\n',
  "src/components/Guides.tsx":
    "export const G = () => <Link className={'underline'} href=\"/a\">a</Link>;\n",
  "src/features/x/Line.tsx": 'export const L = () => <a className={`underline`} href="/a">a</a>;\n',
};
const ALLOWED = {
  "src/components/Prose.tsx":
    'export const P = () => <a className={proseLinkClass} href="/a">a</a>;\nexport const Q = () => <a className="underline decoration-dotted" href="/b">b</a>;\nexport const R = () => <span data-x="className=\\"underline\\"" />;\n',
  "src/components/Prose.test.tsx":
    'export const T = () => <a className="underline" href="/a">a</a>;\n',
};

describe(RULE, () => {
  it("refuses a bare underline in production tsx and leaves the rest alone", () => {
    const { diagnostics, errored } = lintFixtures({ ...REFUSED, ...ALLOWED });
    expect(errored).toEqual([]);
    const files = diagnostics.filter((d) => d.rule === RULE).map((d) => d.file);
    expect(files.sort()).toEqual(Object.keys(REFUSED).sort());
  });
});
