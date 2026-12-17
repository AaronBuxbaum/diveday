import { describe, expect, it } from "vitest";
import { lintFixtures } from "./lint-fixtures.mjs";
import { HEAD_LINES, ownCard, REAL_CARDS, realCard, shopCard } from "./og-card-fixtures.mjs";

const RULE = "ogCardChrome";
const without = (needle) => HEAD_LINES.filter((line) => !line.includes(needle));

/** Each case is its own card file, so a refusal names the case that raised it. */
function verdicts(cases) {
  const files = Object.fromEntries(
    cases.map(([name, contents], index) => [
      name.startsWith("src/") ? name : `src/app/case-${index}/opengraph-image.tsx`,
      contents,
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
  it("refuses a card that draws its own chrome or skips the shared calls", () => {
    const cases = [
      ["no shared chrome import", ownCard({ head: without("@/app/_og/card") })],
      ["no next/og import", ownCard({ head: without("next/og") })],
      [
        "no rasterizer call",
        ownCard().replace("  await allowSvgRasterization();", "  allowSvgRasterization();"),
      ],
      [
        "no rasterizer call, arrow",
        ownCard({ shape: "arrow" }).replace("  await allowSvgRasterization();", ""),
      ],
      [
        "no shared chrome import, exported as { Image as default }",
        `${ownCard({ head: without("@/app/_og/card") }).replace(
          "export default async function Image() {",
          "async function Image() {",
        )}export { Image as default };\n`,
      ],
      [
        "no next/og import, exported as { handler as GET }",
        `${ownCard({ head: without("next/og"), shape: "arrow" }).replace(
          "export const GET = async () => {",
          "const handler = async () => {",
        )}export { handler as GET };\n`,
      ],
      ["a hand-drawn bubble", ownCard({ body: "<div style={{ borderRadius: 999 }} />" })],
      ["a bubble in a string", ownCard({ body: '<div data-x="borderRadius" />' })],
      ["a raw hex in a style", ownCard({ body: '<p style={{ color: "#0e7490" }}>x</p>' })],
      ["a raw hex attribute", ownCard({ body: '<svg fill="#fff" />' })],
      ["a raw hex in a template", ownCard({ body: "<p style={{ color: `#071720` }}>x</p>" })],
      ["a raw hex in text", ownCard({ body: "<p>#abcdef</p>" })],
      [
        "a local WORDMARK",
        ownCard().replace(
          "export default async function Image() {",
          "export default async function Image() {\n  const WORDMARK = null;",
        ),
      ],
      [
        "a local CARD_STYLE, arrow",
        ownCard({ shape: "arrow" }).replace(
          "export const GET = async () => {",
          "export const GET = async () => {\n  const CARD_STYLE = {};",
        ),
      ],
      [
        "src/app/link-card/route.tsx",
        ownCard({ shape: "arrow", body: '<div style={{ background: "#071720" }} />' }),
      ],
      [
        "src/app/s/[shopSlug]/trips/[id]/opengraph-image.tsx",
        shopCard({ body: "<div style={{ borderRadius: 4 }} />" }),
      ],
    ];
    for (const [name, lines] of verdicts(cases)) expect(lines, name).toHaveLength(1);
  });

  it("leaves a card wearing the shared chrome, and everything that is not a card, alone", () => {
    const cases = [
      ["a function card", ownCard()],
      ["an arrow card", ownCard({ shape: "arrow" })],
      ["a shop card", shopCard()],
      [
        "comments naming what is refused",
        `// borderRadius #0e7490 const WORDMARK\n${ownCard({ body: "{/* #fff borderRadius */}" })}`,
      ],
      ["a hash that is no colour", ownCard({ body: "<p>#1 #12 #ghijkl #abcdefabc</p>" })],
      ["src/app/page.tsx", 'export const p = { borderRadius: 4, color: "#fff" };\n'],
      ["src/app/x/opengraph-image.test.tsx", "export const p = { borderRadius: 4 };\n"],
      ["src/components/opengraph-image.tsx", "export const p = { borderRadius: 4 };\n"],
    ];
    for (const [name, lines] of verdicts(cases)) expect(lines, name).toEqual([]);
  });

  it("lints every real card clean under its own path", () => {
    const { diagnostics, errored } = lintFixtures(
      Object.fromEntries(REAL_CARDS.map((file) => [file, realCard(file)])),
    );
    expect(errored).toEqual([]);
    expect(diagnostics.filter((d) => d.rule === RULE)).toEqual([]);
  });
});
