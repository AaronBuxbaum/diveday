import { describe, expect, it } from "vitest";
import switching from "@/i18n/locales/en-US/content/switching.json";
import { MIGRATION_GUIDE_SLUGS, MIGRATION_GUIDES } from "@/lib/public-site/migration-guides";
import {
  ALONGSIDE_SKELETON_LINES,
  GUIDE_SKELETON_LINES,
  SPREADSHEET_SKELETON_LINES,
} from "./guide-skeleton-lines";

/** **Every guide's skeleton knows how its own words wrap**. */
describe("the switching guides' skeleton line counts", () => {
  it("has an entry for every registered guide, and for nothing else", () => {
    expect(Object.keys(GUIDE_SKELETON_LINES).sort()).toEqual([...MIGRATION_GUIDE_SLUGS].sort());
  });

  it("draws one paragraph per paragraph of each guide's you-are-here band", () => {
    for (const guide of MIGRATION_GUIDES) {
      expect(GUIDE_SKELETON_LINES[guide.slug]?.context, guide.slug).toHaveLength(
        guide.context.length,
      );
      expect(GUIDE_SKELETON_LINES[guide.slug]?.list, guide.slug).toBeUndefined();
    }
  });

  it("draws the spreadsheet guide's two paragraphs and one list item per wedge", () => {
    expect(SPREADSHEET_SKELETON_LINES.context).toHaveLength(2);
    expect(SPREADSHEET_SKELETON_LINES.list).toHaveLength(
      Object.keys(switching.spreadsheet.wedge).length,
    );
  });

  it("draws the alongside guide's two paragraphs and one list item per tool", () => {
    expect(ALONGSIDE_SKELETON_LINES.context).toHaveLength(2);
    expect(ALONGSIDE_SKELETON_LINES.list).toHaveLength(
      Object.keys(switching.alongside.tools).length,
    );
  });
});
