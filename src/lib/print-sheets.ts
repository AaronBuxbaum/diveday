/**
 * **The shop on paper** — ADR 20260908-one-hand, decision 6, lever X.
 *
 * The framework-free half of the one sheet the shop prints from the app on its
 * own paper: the paper pass, handed at the counter to a diver without a phone.
 * Which paper it is printed on, the box that paper leaves, and what its code
 * carries.
 *
 * **A sheet reads what its page reads.** Nothing here is stored copy.
 */

import { shopPath } from "./platform/staff-notices";
import { publicSchedulePath } from "./public-site/public-routes";

/**
 * The paper a sheet is drawn to. A sheet is drawn to the paper it is meant
 * for, so the shop's printer is told what to load rather than asked to scale a
 * letter-sized render down to A6 ({@link PRINT_SHEET_PAPER_MM} is how it is
 * told).
 */
export type PrintSheetPaper = "A6 portrait" | "Letter or A4" | "Receipt 58 mm";

/** The paper pass's paper. */
export const PAPER_PASS_PAPER: PrintSheetPaper = "A6 portrait";

/**
 * **The pass on a receipt roll**: the thermal printers a counter already has
 * beside the till, 58 mm and 80 mm alike. The page is the 58 mm roll and the
 * sheet its 48 mm middle (5 mm of margin each side), the width both rolls print
 * without clipping. The length is the roll's: it runs as long as the pass.
 */
export const PAPER_PASS_RECEIPT_PAPER: PrintSheetPaper = "Receipt 58 mm";

/** The sheet's width on a receipt roll, in millimetres: what 58 mm and 80 mm printers both hold. */
export const RECEIPT_SHEET_WIDTH_MM = 48;

/** The counter card's paper: the same A6, stood on the desk. */
export const COUNTER_CARD_PAPER: PrintSheetPaper = "A6 portrait";

/**
 * **The packets' paper: whatever the shop's printer holds** (issue #2745).
 * The trip, day and medical-alerts packets run to several pages, so they never
 * name a size: a US shop loads Letter and everyone else A4, and the sheet is
 * drawn to the narrower of the two so it fits either without scaling.
 */
export const PACKET_PAPER: PrintSheetPaper = "Letter or A4";

/**
 * The app-wide `@page` margin (`globals.css`), which the packets keep: their
 * named departure pages add the identity lines above it and the page count
 * below it.
 */
const PACKET_MARGIN_MM = 12.7;

/**
 * The `@page` block a sheet carries.
 *
 * A margin rather than none: the band and the fold line run to the edge of the
 * sheet by design, and every printer has an unprintable border, so a zero
 * margin is how a shop discovers its sheet lost the top of its own name.
 * The sheet's own box is sized to what is left.
 */
const PRINT_SHEET_MARGIN_MM = 6;

/** A receipt: the margin above and below the pass. */
const RECEIPT_MARGIN_MM = 3;

/**
 * The paper's own size, in millimetres, as `@page size` is told it.
 *
 * **Measured, never named.** `size: A6 portrait` is valid CSS that Chromium
 * drops as an unknown keyword (it knows A3 to A5, and not A6), so the whole
 * declaration went and the counter card printed as a postcard in the corner of
 * a Letter page. Two lengths are understood by every engine that reads `size`.
 */
const PRINT_SHEET_PAPER_MM = {
  "A6 portrait": { width: 105, height: 148 },
  // A4's width and Letter's height: the box that fits on both.
  "Letter or A4": { width: 210, height: 279.4 },
  // A roll has no page height; the printer cuts it. The page is only as tall as
  // the longest pass a shop prints (a dozen lines and a code).
  "Receipt 58 mm": { width: 58, height: 200 },
} satisfies Record<PrintSheetPaper, { width: number; height: number }>;

export function printSheetPageRule(paper: PrintSheetPaper): string {
  // The packets keep the app's own `@page`: the printer's paper, the page count.
  if (paper === PACKET_PAPER) return "";
  const { width, height } = PRINT_SHEET_PAPER_MM[paper];
  // The roll keeps its own side gutter and a short top and bottom, so no paper
  // is fed past the pass.
  if (paper === PAPER_PASS_RECEIPT_PAPER) {
    const side = (width - RECEIPT_SHEET_WIDTH_MM) / 2;
    return `@page{size:${width}mm ${height}mm;margin:${RECEIPT_MARGIN_MM}mm ${side}mm;@bottom-right{content:none}}`;
  }
  // The page number the app's own `@page` prints in its corner is for a
  // packet that runs to several pages; a card is one sheet, and the number
  // would land on the shop's fold line.
  return `@page{size:${width}mm ${height}mm;margin:${PRINT_SHEET_MARGIN_MM}mm;@bottom-right{content:none}}`;
}

/**
 * The printable box of a sheet, in millimetres — the paper less its margins.
 *
 * The height is a **floor**. A sheet whose content outgrows its paper takes a
 * second page rather than clipping.
 */
export const PRINT_SHEET_BOX_MM: Record<PrintSheetPaper, { width: number; height: number | null }> =
  {
    "A6 portrait": {
      width: PRINT_SHEET_PAPER_MM["A6 portrait"].width - 2 * PRINT_SHEET_MARGIN_MM,
      height: PRINT_SHEET_PAPER_MM["A6 portrait"].height - 2 * PRINT_SHEET_MARGIN_MM,
    },
    // A roll: the 48 mm middle, as long as the pass.
    "Receipt 58 mm": { width: RECEIPT_SHEET_WIDTH_MM, height: null },
    // No floor: a packet sheet is as long as its roster, over as many pages.
    "Letter or A4": {
      width: PRINT_SHEET_PAPER_MM["Letter or A4"].width - 2 * PACKET_MARGIN_MM,
      height: null,
    },
  };

/**
 * What the paper pass's code carries: the booking's id, and nothing else.
 *
 * Not a URL, not a name, not the shop. A booking id is not a capability — the
 * counter resolves it against the session's own shop — so a pass left on a boat
 * seat hands a finder nothing, and the code cannot become a second, quieter
 * spelling of a waiver link (the capability rule in
 * docs/engineering/capability-telemetry-runbook.md). `print-sheets.test.ts`
 * pins it, because the cheapest way for this to rot is somebody making the code
 * "more useful".
 */
export function passCodePayload(bookingId: string): string {
  return bookingId;
}

/**
 * The storefront's address as a sheet prints it: no scheme, because paper is
 * read by a person rather than clicked.
 *
 * The path alone when the app has no public origin configured — a sheet that
 * printed `https://undefined/s/blue-mantis` would be worse than one that
 * printed nothing, and this is the one line on a sheet that says where the shop
 * lives.
 */
export function storefrontAddress(shopSlug: string, origin: string | null): string {
  return paperAddress(publicSchedulePath(shopSlug), origin);
}

/** Any public page's address as a sheet prints it, by the same rule. */
export function paperAddress(path: string, origin: string | null): string {
  if (!origin) return path;
  return `${origin.replace(/^https?:\/\//, "").replace(/\/+$/, "")}${path}`;
}

/**
 * Where a departure's packet is drawn: the trip page in its print state
 * (`?print=1`, #2736), the way the blow-out is `?blowout=1`.
 */
export function tripPacketPath(shopSlug: string, tripId: string): string {
  return `${shopPath(shopSlug, "trips", tripId)}?print=1`;
}

/**
 * Where a booking's paper pass is drawn.
 *
 * Built with `shopPath`, which escapes every segment, so a booking id can never
 * rewrite the route it names.
 */
export function paperPassPath(
  shopSlug: string,
  tripId: string,
  bookingId: string,
  { receipt = false }: { receipt?: boolean } = {},
): string {
  const pass = `${shopPath(shopSlug, "trips", tripId)}?pass=${encodeURIComponent(bookingId)}`;
  return receipt ? `${pass}&receipt=1` : pass;
}

/**
 * **A page opened by a bearer link prints without the link.** Browsers print
 * the page's URL in the header or footer they draw in the `@page` margin
 * (Firefox by default, Chrome with "Headers and footers" on), and on a page
 * like the doctor's that URL is the diver's waiver capability, carried on paper
 * to a clinic's front desk (security review of layer r5-3, F2). A zero margin
 * leaves the browser nowhere to draw them; the padding gives the content back
 * the white border a printer needs, and the app's own page number goes with
 * the margin it lived in.
 */
export const CAPABILITY_PAGE_PRINT_MARGIN_MM = 12;

export function capabilityPagePrintRule(): string {
  // No named page may bring a margin back: a page kept alive from an earlier
  // visit (a hidden route's `<style>`) can still name one (#2745 review).
  return `@page{margin:0;@bottom-right{content:none}}@media print{body{padding:${CAPABILITY_PAGE_PRINT_MARGIN_MM}mm}body,[data-departure-paper]{page:auto!important}}`;
}
