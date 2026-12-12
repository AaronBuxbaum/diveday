import { describe, expect, it } from "vitest";
import { routeSource } from "@/test/route-source";

/**
 * The dispute sheet is a Server Component over one read and one write, so
 * this reads its source; the sheet itself is rendered in
 * `_components/DisputeSheetPaper.test.tsx`.
 */
const strip = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
const PAGE = strip(routeSource(import.meta.dirname, "page.tsx"));
const CODE = strip(routeSource(import.meta.dirname, "page-body.tsx"));

describe("the dispute sheet page", () => {
  /** Issue #2390: owner or manager only, and opening it writes the trail line. */
  it("gates on the export permission, then reads, then records the opening", () => {
    expect(PAGE).toContain(
      'allow: canPersonExportDisputeSheet,\n  refusal: ({ id }) => ({ notice: "dispute-not-authorized", landing: ["orders", id] }),',
    );
    expect(PAGE).toContain("export default staffPage(DisputeSheetPageBody, {");
    const reads = CODE.indexOf("await getDisputeSheet(");
    const missing = CODE.indexOf("if (!sheet) notFound();");
    const records = CODE.indexOf(
      "await recordDisputeSheetOpened(db, shop.id, orderId, session.user.personId);",
    );
    expect(reads).toBeGreaterThan(-1);
    expect(missing).toBeGreaterThan(reads);
    expect(records).toBeGreaterThan(missing);
  });

  /** Issue #2745: one sheet behind `SheetDocument`, nothing forked for print. */
  it("is a sheet of the shop's paper with the way back to the order, and no fork", () => {
    expect(CODE).toContain("<SheetDocument");
    expect(CODE).toContain("<DisputeSheetPaper sheet={sheet}");
    expect(CODE).toContain('backHref={shopPath(shopSlug, "orders", orderId)}');
    expect(CODE).not.toMatch(/print:|StaffPage(?!BodyProps)|EyebrowWayUp|PrintButton/);
  });
});
