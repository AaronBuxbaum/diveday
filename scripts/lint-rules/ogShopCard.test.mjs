import { describe, expect, it } from "vitest";
import { lintFixtures } from "./lint-fixtures.mjs";
import { REAL_CARDS, realCard, shopCard } from "./og-card-fixtures.mjs";

const RULE = "ogShopCard";

/** Each case is its own shop card, so a refusal names the case that raised it. */
function verdicts(cases) {
  const files = Object.fromEntries(
    cases.map(([name, contents], index) => [
      name.startsWith("src/") ? name : `src/app/s/[shopSlug]/case-${index}/opengraph-image.tsx`,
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
  it("refuses DiveDay's tagline, a missing credit, and a second lockup on a shop's card", () => {
    const cases = [
      ["DiveDay's tagline", shopCard({ body: "{ogCredit()}\n      {OG_TAGLINE}" })],
      ["no credit at the foot", shopCard({ body: "<p>Book now</p>" })],
      ["a credit that is only named", shopCard({ body: "{ogCredit}" })],
      ["the lockup as the headline", shopCard({ body: "{ogCredit()}\n      {OG_WORDMARK}" })],
      [
        "src/app/s/[shopSlug]/trips/[id]/twitter-image.tsx",
        shopCard({ body: "{ogCredit()}\n      {OG_WORDMARK}" }),
      ],
    ];
    for (const [name, lines] of verdicts(cases)) expect(lines, name).toHaveLength(1);
  });

  it("leaves a shop's card with one fallback lockup, or none, alone, and DiveDay's own cards", () => {
    const cases = [
      ["the fallback lockup", shopCard()],
      ["no lockup at all", shopCard({ fallback: "<p>Blue Mantis Divers</p>" })],
      ["the tagline in a comment", `// OG_TAGLINE\n${shopCard()}`],
      [
        "src/app/(marketing)/(live)/water/[area]/opengraph-image.tsx",
        shopCard({ body: "{OG_TAGLINE}\n      {OG_WORDMARK}" }),
      ],
      ["src/app/link-card/route.tsx", shopCard({ body: "{OG_TAGLINE}" })],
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
