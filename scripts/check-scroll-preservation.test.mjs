import { describe, expect, it } from "vitest";

import {
  findScrollMountViolations,
  mountsPreserveFormScroll,
} from "./check-scroll-preservation.mjs";

describe("PreserveFormScroll mount", () => {
  it("recognizes a JSX mount, not the import or the sibling effects component", () => {
    expect(
      mountsPreserveFormScroll(
        'import { PreserveFormScroll } from "@/components/PreserveFormScroll";',
      ),
    ).toBe(false);
    expect(mountsPreserveFormScroll("<PreserveFormScrollEffects />")).toBe(false);
    expect(mountsPreserveFormScroll("<PreserveFormScroll />")).toBe(true);
    expect(
      mountsPreserveFormScroll("<PreserveFormScroll>\n  <Child />\n</PreserveFormScroll>"),
    ).toBe(true);
  });

  it("passes when only the root layout mounts it", () => {
    const layoutFiles = [
      { file: "src/app/layout.tsx", contents: "<body>\n  <PreserveFormScroll />\n</body>" },
      { file: "src/app/shop/[shopSlug]/layout.tsx", contents: "<body>{children}</body>" },
      { file: "src/app/s/[shopSlug]/layout.tsx", contents: "<body>{children}</body>" },
    ];
    expect(findScrollMountViolations(layoutFiles)).toEqual([]);
  });

  it("fails when a second layout mounts it too — the regression this check exists for", () => {
    const layoutFiles = [
      { file: "src/app/layout.tsx", contents: "<body>\n  <PreserveFormScroll />\n</body>" },
      {
        file: "src/app/(token)/ready/[token]/layout.tsx",
        contents: "<body>\n  <PreserveFormScroll />\n  {children}\n</body>",
      },
    ];
    const violations = findScrollMountViolations(layoutFiles);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/app/(token)/ready/[token]/layout.tsx");
    expect(violations[0]).toContain("renders <PreserveFormScroll />");
  });

  it("fails when the root layout is missing the mount", () => {
    const layoutFiles = [
      { file: "src/app/layout.tsx", contents: "<body>{children}</body>" },
      { file: "src/app/shop/[shopSlug]/layout.tsx", contents: "<body>{children}</body>" },
    ];
    const violations = findScrollMountViolations(layoutFiles);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/app/layout.tsx");
    expect(violations[0]).toContain("does not render <PreserveFormScroll />");
  });

  it("fails when the root layout is entirely absent from the given set", () => {
    const layoutFiles = [
      { file: "src/app/shop/[shopSlug]/layout.tsx", contents: "<body>{children}</body>" },
    ];
    const violations = findScrollMountViolations(layoutFiles);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("src/app/layout.tsx");
  });
});
