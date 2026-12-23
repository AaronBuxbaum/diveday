import Link from "next/link";
import type { ReactNode } from "react";
import { tapTargetOverhangClass } from "@/components/ui/button";

/** The eyebrow (ADR 20260901-diveday-reimagined's system sheet); `leading-4` lets the pending `h-4` bar stand in exactly. */
const EYEBROW_SHAPE = "text-[11px] leading-4 font-bold tracking-[0.16em] uppercase";

export const EYEBROW_CLASS = `${EYEBROW_SHAPE} text-primary`;

/**
 * A 44px tap target that costs the layout 16px, like a `<p>`. The box must be 44px (axe measures the
 * element, WCAG 2.5.8); the flow must be 16 so linked and unlinked headers match. A margin on the
 * inline-flex link cannot move its line box, so a block wrapper is the eyebrow's line box. The spare
 * 28px goes above the line, none below, so the focus ring stays clear of the title. Pinned by
 * `ShopPageHeader.test.tsx`.
 */
const EYEBROW_TAP_WRAPPER = `${tapTargetOverhangClass.up.line} h-4`;

/**
 * The 44px floor with content on the bottom edge (`tapTargetOverhangClass.up`, see `EYEBROW_TAP_WRAPPER`).
 * One row as content, so the chevron centres on the words.
 */
const EYEBROW_TAP_TARGET = tapTargetOverhangClass.up.target;

/** The eyebrow-as-breadcrumb for `TripPageHeader`, shared so the back link stays one decision. */
export function EyebrowBackLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <span className={EYEBROW_TAP_WRAPPER}>
      <Link
        href={href}
        className={`${EYEBROW_TAP_TARGET} ${EYEBROW_SHAPE} text-primary hover:underline`}
      >
        {/* One row, the words' line box, so chevron and words share a centre line; `min-h-4` lets a
            wrapped eyebrow grow upward inside the link's box. */}
        <span className="flex min-h-4 items-center gap-2">
          {/* The viewBox is cut to the stroke across, so the ink starts at the title's column. */}
          <svg
            aria-hidden="true"
            viewBox="7.75 0 8.5 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeLinejoin="round"
            className="h-3 w-auto shrink-0"
          >
            <path d="m15 18-6-6 6-6" />
          </svg>
          {children}
        </span>
      </Link>
    </span>
  );
}
