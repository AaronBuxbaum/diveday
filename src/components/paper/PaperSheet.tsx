import type { CSSProperties, ReactNode } from "react";
import {
  PAPER_PASS_RECEIPT_PAPER,
  PRINT_SHEET_BOX_MM,
  type PrintSheetPaper,
} from "@/lib/platform/print-sheets";

/**
 * **One sheet of the shop's paper** — ADR 20260908-one-hand, decision 6,
 * lever X.
 *
 * The band, the body and the fold line, at a fixed size in millimetres.
 *
 * Two things it owns:
 *
 * - **The box.** `PRINT_SHEET_BOX_MM` is the paper less the `@page` margin the
 *   route declares, so what is drawn here is the page that comes out of the
 *   printer. It is a floor — a sheet whose content outgrows its paper takes a
 *   second page rather than cutting a word off.
 * - **The paper face.** Inside a sheet the semantic tokens are the sheet's
 *   own (`--sheet-*`, `globals.css`), on screen and on paper alike, so what a
 *   staffer reviews before printing is the page that comes out and nothing
 *   is repainted for print. That face is ink on white and nothing else: no
 *   fill, no colour, no brand band (`.claude/rules/print-ink.md`).
 *
 * The fold line is not decoration: paper outlives the morning it was printed,
 * and the date plus the storefront's address is how a diver holding it can
 * tell how old it is.
 */
export function PaperSheet({
  paper,
  band,
  foldLeft,
  foldRight,
  lang,
  children,
}: {
  paper: PrintSheetPaper;
  /** The sheet's own language when it is not the page's: the paper pass prints in the diver's (item 49). */
  lang?: string;
  /** What sits in the ruled band across the head of the sheet. */
  band: ReactNode;
  /** The print date, always. */
  foldLeft: ReactNode;
  /** The storefront's address. */
  foldRight: ReactNode;
  children: ReactNode;
}) {
  const box = PRINT_SHEET_BOX_MM[paper];
  return (
    <section
      className={sheetClass(paper, box.height === null)}
      lang={lang}
      style={
        {
          // A packet's sheet is the paper's width at most: it prints inside
          // whatever gutter its page keeps, and never wider than either paper.
          width: box.height === null ? "100%" : `${box.width}mm`,
          maxWidth: box.height === null ? `${box.width}mm` : undefined,
          // A floor: a sheet that outgrows its paper takes a second page rather
          // than losing a word. A packet's sheet has none; it runs as long as
          // its roster.
          minHeight: box.height === null ? undefined : `${box.height}mm`,
        } as CSSProperties
      }
    >
      <div className="paper-sheet-band">{band}</div>
      <div className="paper-sheet-body">{children}</div>
      <div className="paper-sheet-fold">
        <span>{foldLeft}</span>
        <span>{foldRight}</span>
      </div>
    </section>
  );
}

/** A receipt roll's sheet keeps the long sheet's flow and tightens its gutters to fit 48 mm. */
function sheetClass(paper: PrintSheetPaper, long: boolean): string {
  if (paper === PAPER_PASS_RECEIPT_PAPER) return "paper-sheet paper-sheet-long paper-sheet-receipt";
  return long ? "paper-sheet paper-sheet-long" : "paper-sheet";
}

/**
 * The shop's mark in the band: its initials, outlined in ink.
 *
 * Initials rather than a logo, for the reason `src/lib/shop-setup/brand.ts` states about
 * badges — DiveDay never draws a mark it has no right to show, and a shop that
 * has uploaded nothing still gets a sheet that looks like itself.
 */
export function SheetMark({ name, size = "md" }: { name: string; size?: "sm" | "md" }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? "")
    .join("");
  return (
    <span
      aria-hidden="true"
      className={`paper-sheet-mark ${size === "sm" ? "size-6 text-[0.5rem]" : "size-8 text-[0.625rem]"}`}
    >
      {initials}
    </span>
  );
}
