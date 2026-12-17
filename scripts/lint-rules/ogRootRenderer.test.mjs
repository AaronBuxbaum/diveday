import { describe, expect, it } from "vitest";

import { lintFixtures } from "./lint-fixtures.mjs";

const RULE = "ogRootRenderer";
const IMPORTS = 'import { ImageResponse } from "next/og";\nexport const x = ImageResponse;\n';

const refused = (files) => {
  const { diagnostics, errored } = lintFixtures(files);
  expect(errored).toEqual([]);
  return diagnostics
    .filter((d) => d.rule === RULE)
    .map((d) => d.file)
    .sort();
};

describe(RULE, () => {
  it("refuses next/og in a metadata image module of the root segment", () => {
    const files = {
      "src/app/opengraph-image.tsx": IMPORTS,
      "src/app/twitter-image.ts": IMPORTS,
      "src/app/icon.tsx": 'export { ImageResponse } from "next/og";\n',
      "src/app/apple-icon.js":
        "export default async function I() {\n  await import('next/og');\n}\n",
      "src/app/icon.jsx": IMPORTS,
    };
    expect(refused(files)).toEqual(Object.keys(files).sort());
  });

  it("leaves a route handler, a deeper card and a root module with no renderer alone", () => {
    expect(
      refused({
        "src/app/link-card/route.tsx": IMPORTS,
        "src/app/s/opengraph-image.tsx": IMPORTS,
        "src/app/sitemap.ts": IMPORTS,
        "src/app/icon.tsx":
          'import { LINK_CARD_SIZE } from "@/lib/public-site/site-metadata";\nexport const s = LINK_CARD_SIZE;\n',
      }),
    ).toEqual([]);
  });
});
