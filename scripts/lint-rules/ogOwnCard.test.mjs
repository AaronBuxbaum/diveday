import { describe, expect, it } from "vitest";
import { lintFixtures } from "./lint-fixtures.mjs";
import { ownCard, REAL_CARDS, realCard } from "./og-card-fixtures.mjs";

const RULE = "ogOwnCard";
const SHOP_CARD = "src/app/s/[shopSlug]/opengraph-image.tsx";

const refused = (files) => {
  const { diagnostics, errored } = lintFixtures(files);
  expect(errored).toEqual([]);
  return diagnostics.filter((d) => d.rule === RULE).map((d) => d.file);
};

describe(RULE, () => {
  it("refuses a card DiveDay owns that does not wear the lockup", () => {
    const files = {
      "src/app/(marketing)/(live)/water/[area]/opengraph-image.tsx": ownCard({
        body: "<p>Reef</p>",
      }),
      "src/app/(token)/recap/[token]/opengraph-image.tsx": ownCard({
        shape: "arrow",
        body: "<p>{String(OG_WORDMARK)}</p>",
      }),
      "src/app/link-card/route.tsx": ownCard({ shape: "arrow", body: "<p>DiveDay</p>" }),
      "src/app/x/twitter-image.tsx": ownCard({ body: "{/* {OG_WORDMARK} */}" }),
    };
    expect(refused(files).sort()).toEqual(Object.keys(files).sort());
  });

  it("leaves a card that wears it alone, in either shape", () => {
    expect(
      refused({
        "src/app/a/opengraph-image.tsx": ownCard(),
        "src/app/link-card/route.tsx": ownCard({ shape: "arrow" }),
      }),
    ).toEqual([]);
  });

  it("lints every real card clean under its own path", () => {
    expect(refused(Object.fromEntries(REAL_CARDS.map((file) => [file, realCard(file)])))).toEqual(
      [],
    );
  });

  it("spares a shop's card only because it sits under /s/", () => {
    const withoutFallback = realCard(SHOP_CARD).replaceAll("{OG_WORDMARK}", "");
    expect(withoutFallback).not.toContain("{OG_WORDMARK}");
    expect(
      refused({
        [SHOP_CARD]: withoutFallback,
        "src/app/(marketing)/shop/opengraph-image.tsx": withoutFallback,
      }),
    ).toEqual(["src/app/(marketing)/shop/opengraph-image.tsx"]);
  });
});
