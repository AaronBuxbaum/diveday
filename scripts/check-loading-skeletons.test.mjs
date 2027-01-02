import { describe, expect, it } from "vitest";

import {
  containerWidth,
  isBuiltAhead,
  SKELETON_EXEMPT,
  skeletonLiteralCount,
  skeletonLiteralCounts,
} from "./check-loading-skeletons.mjs";

describe("containerWidth", () => {
  it("reads the width off the container idiom every page-owned <main> uses", () => {
    expect(
      containerWidth(
        '<main className="mx-auto w-full max-w-4xl flex-1 px-4 py-8 sm:px-6 sm:py-10">',
      ),
    ).toBe("max-w-4xl");
  });

  it("reads it out of a ternary, where the embed variant puts the class mid-expression", () => {
    // src/app/s/[shopSlug]/trips/[id]/page.tsx: the non-embed branch owns the
    // width, and it is not the first string in the attribute.
    expect(
      containerWidth(
        'isEmbed ? "w-full flex-1 px-3 py-4" : "mx-auto w-full max-w-2xl flex-1 px-6 py-16"',
      ),
    ).toBe("max-w-2xl");
  });

  it("keeps a print variant out of the answer", () => {
    expect(
      containerWidth('"mx-auto w-full max-w-5xl flex-1 px-6 py-10 print:max-w-none print:px-10"'),
    ).toBe("max-w-5xl");
  });

  it("is null for a page whose layout owns the container", () => {
    // The trip family: `layout.tsx` holds the <main>, pages render into it.
    expect(containerWidth('<div className="animate-pulse">')).toBeNull();
  });

  it("is null for a page that delegates its container to a component", () => {
    expect(containerWidth("export default staffPage(SettingsPageBody, SETTINGS_GATE);")).toBeNull();
  });

  it("ignores a max-w on an inner element that is not the container", () => {
    // The shape that made two routes look like width mismatches when they were
    // not: a SectionCard and a prose paragraph, neither of them the page's
    // container.
    expect(containerWidth('<SectionCard as="div" padding="lg" className="max-w-2xl">')).toBeNull();
    expect(containerWidth('<p className="mt-3 max-w-prose text-sm text-muted">')).toBeNull();
  });
});

describe("SKELETON_EXEMPT", () => {
  it("covers exactly the routes with no ancestor boundary to fall back to", () => {
    expect(Object.keys(SKELETON_EXEMPT).sort()).toEqual(["sign-in"]);
  });

  it("states a reason for each, since an exemption nobody can weigh is one nobody removes", () => {
    for (const [route, reason] of Object.entries(SKELETON_EXEMPT)) {
      expect(reason, route).toMatch(/\w+\s+\w+/);
    }
  });
});

describe("isBuiltAhead", () => {
  it("excuses only the pages built whole, never one that answers per visit", () => {
    for (const route of [
      "(marketing)",
      "(marketing)/pricing",
      "(marketing)/es/switching/[competitor]",
    ])
      expect(isBuiltAhead(route), route).toBe(true);
    for (const route of [
      "(marketing)/(live)/status",
      "(marketing)/(live)/water/[area]",
      "sign-in",
      "shop",
    ])
      expect(isBuiltAhead(route), route).toBe(false);
  });
});

describe("skeletonLiteralCount", () => {
  it("counts each hand-drawn bar and pulse wrapper", () => {
    const source =
      '<div className="animate-pulse"><div className="h-4 bg-surface-sunken" /><div className="bg-surface-sunken" /></div>';
    expect(skeletonLiteralCount(source)).toBe(3);
  });

  it("counts nothing for a page composed of pending primitives, or for a comment", () => {
    expect(skeletonLiteralCount("<ShopPageHeader pending />")).toBe(0);
    expect(skeletonLiteralCount("// no bg-surface-sunken here\nconst a = 1;")).toBe(0);
  });
});

describe("skeletonLiteralCounts", () => {
  /**
   * The rule is absolute (ADR 20261104-loading-face-is-the-primitives-pending-face):
   * no ratchet, no allowance per file. Every loading face is composed of pending
   * primitives, so the tree as it stands carries none.
   */
  it("finds no hand-drawn bar or pulse in any loading.tsx", async () => {
    expect(await skeletonLiteralCounts()).toEqual({});
  });
});
