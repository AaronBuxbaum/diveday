/** The shop on paper (ADR 20260908-one-hand): which paper a sheet is drawn to and what its code carries. */

import { publicSchedulePath } from "@/lib/public-site/public-routes";
import { shopPath } from "./staff-notices";

/** A sheet is drawn to its paper, so the printer is told what to load rather than asked to scale. */
export type PrintSheetPaper = "A6 portrait" | "Letter or A4" | "Receipt 58 mm";

export const PAPER_PASS_PAPER: PrintSheetPaper = "A6 portrait";

/** The 58 mm roll; the sheet is its 48 mm middle, which 58 mm and 80 mm printers both print. */
export const PAPER_PASS_RECEIPT_PAPER: PrintSheetPaper = "Receipt 58 mm";

const RECEIPT_SHEET_WIDTH_MM = 48;

export const COUNTER_CARD_PAPER: PrintSheetPaper = "A6 portrait";

/** The packets never name a size: drawn to the narrower of Letter and A4 so either fits. */
export const PACKET_PAPER: PrintSheetPaper = "Letter or A4";

/** The app-wide `@page` margin (`globals.css`), which the packets keep. */
const PACKET_MARGIN_MM = 12.7;

/** Every printer has an unprintable border, and the band runs to the sheet's edge. */
const PRINT_SHEET_MARGIN_MM = 6;

const RECEIPT_MARGIN_MM = 3;

/** In millimetres: Chromium drops `size: A6` as an unknown keyword, so the size is measured, never named. */
const PRINT_SHEET_PAPER_MM = {
  "A6 portrait": { width: 105, height: 148 },
  // A4's width and Letter's height: the box that fits on both.
  "Letter or A4": { width: 210, height: 279.4 },
  // A roll has no page height; the printer cuts it.
  "Receipt 58 mm": { width: 58, height: 200 },
} satisfies Record<PrintSheetPaper, { width: number; height: number }>;

export function printSheetPageRule(paper: PrintSheetPaper): string {
  if (paper === PACKET_PAPER) return "";
  const { width, height } = PRINT_SHEET_PAPER_MM[paper];
  if (paper === PAPER_PASS_RECEIPT_PAPER) {
    const side = (width - RECEIPT_SHEET_WIDTH_MM) / 2;
    return `@page{size:${width}mm ${height}mm;margin:${RECEIPT_MARGIN_MM}mm ${side}mm;@bottom-right{content:none}}`;
  }
  // A card is one sheet; the packet's page number would land on its fold line.
  return `@page{size:${width}mm ${height}mm;margin:${PRINT_SHEET_MARGIN_MM}mm;@bottom-right{content:none}}`;
}

/** The printable box, in millimetres; the height is a floor, and overflow takes a second page. */
export const PRINT_SHEET_BOX_MM: Record<PrintSheetPaper, { width: number; height: number | null }> =
  {
    "A6 portrait": {
      width: PRINT_SHEET_PAPER_MM["A6 portrait"].width - 2 * PRINT_SHEET_MARGIN_MM,
      height: PRINT_SHEET_PAPER_MM["A6 portrait"].height - 2 * PRINT_SHEET_MARGIN_MM,
    },
    "Receipt 58 mm": { width: RECEIPT_SHEET_WIDTH_MM, height: null },
    "Letter or A4": {
      width: PRINT_SHEET_PAPER_MM["Letter or A4"].width - 2 * PACKET_MARGIN_MM,
      height: null,
    },
  };

/**
 * The booking id and nothing else: not a capability, so a pass left on a boat hands a finder
 * nothing. `print-sheets.test.ts` pins it.
 */
export function passCodePayload(bookingId: string): string {
  return bookingId;
}

/** The storefront's address without a scheme, or the path alone when no public origin is configured. */
export function storefrontAddress(shopSlug: string, origin: string | null): string {
  return paperAddress(publicSchedulePath(shopSlug), origin);
}

export function paperAddress(path: string, origin: string | null): string {
  if (!origin) return path;
  return `${origin.replace(/^https?:\/\//, "").replace(/\/+$/, "")}${path}`;
}

/** The trip page in its print state (`?print=1`). */
export function tripPacketPath(shopSlug: string, tripId: string): string {
  return `${shopPath(shopSlug, "trips", tripId)}?print=1`;
}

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
 * A page opened by a bearer link prints with no `@page` margin, so the browser has nowhere to print
 * the capability URL in its header or footer; the padding gives back the border.
 */
export const CAPABILITY_PAGE_PRINT_MARGIN_MM = 12;

export function capabilityPagePrintRule(): string {
  // A named page kept alive from an earlier visit could otherwise bring a margin back.
  return `@page{margin:0;@bottom-right{content:none}}@media print{body{padding:${CAPABILITY_PAGE_PRINT_MARGIN_MM}mm}body,[data-departure-paper]{page:auto!important}}`;
}
