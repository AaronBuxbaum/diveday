import { type ReactNode, useId } from "react";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";

/**
 * Canonical section-card shell (docs/design/forms-and-controls.md): no radius, fill, elevation or
 * tone props (ADR 20261001-logbook). `card.test.tsx` guards the spelling.
 */
const PADDING = {
  none: "",
  md: "p-4 sm:p-5",
  lg: "p-5 sm:p-6",
} as const;

export type SectionCardPadding = keyof typeof PADDING;

/** The chrome as a class string, so a `loading.tsx` skeleton is the shape that replaces it. */
export function sectionCardClass({
  padding = "md",
  className = "",
}: {
  padding?: SectionCardPadding;
  className?: string;
} = {}): string {
  return `rounded-panel border border-border bg-surface shadow-bed ${PADDING[padding]} ${className}`
    .replace(/\s+/g, " ")
    .trim();
}

/** Callers supply the semantic border and fill. */
export const TONE_PANEL_CLASS = "rounded-panel border p-4 shadow-bed sm:p-5";

export const TONE_PANEL_LG_CLASS = "rounded-panel border p-5 shadow-bed sm:p-6";

/** Overlays keep their own elevation (ADR 20260901-diveday-reimagined). */
export const TONE_PANEL_IN_OVERLAY_CLASS = "rounded-panel border p-4 sm:p-5";

export const INSET_NOTE_BOX = "rounded-lg px-3 py-2 text-sm";
export const INSET_NOTE_CLASS = `${INSET_NOTE_BOX} bg-surface-sunken text-muted`;

/** For a fill flush against the panel border. Never clip the card: rings need room outside it. */
export const PANEL_INNER_RADIUS = "rounded-[calc(var(--radius-panel)-1px)]";

const CARD_SUMMARY_HOVER = {
  neutral: "hover:bg-surface-sunken",
  // A tinted band keeps its tint: grey would paint the danger out.
  danger: "hover:bg-danger/5",
} as const;

/** A card disclosure's face; padding and focus room are the caller's (docs/design/pixel-craft.md). */
export function cardSummaryClass({
  tone = "neutral",
  className = "",
}: {
  tone?: keyof typeof CARD_SUMMARY_HOVER;
  className?: string;
} = {}): string {
  return `flex cursor-pointer list-none items-start gap-3 ${PANEL_INNER_RADIUS} [[open]>&]:rounded-b-none transition-colors select-none [&::-webkit-details-marker]:hidden ${CARD_SUMMARY_HOVER[tone]} ${className}`
    .replace(/\s+/g, " ")
    .trim();
}

type SectionCardElement = "section" | "div" | "article" | "aside" | "ul" | "li" | "details";

/** Two heading levels: `h2` for a section, `h3` for a card under a group's `h2`. */
const TITLE_CLASS = {
  h2: SECTION_TITLE_CLASS,
  h3: "text-base font-semibold",
} as const;

/** A short id-safe slug of a string title, bounded; a `ReactNode` title falls back to `title`. */
function titleSlug(title: ReactNode): string {
  if (typeof title !== "string") return "title";
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return slug || "title";
}

export function SectionCard({
  as: Tag = "section",
  open,
  title,
  titleAs = "h2",
  description,
  actions,
  padding = "md",
  id,
  className = "",
  "aria-label": ariaLabel,
  pending = false,
  children,
}: {
  as?: SectionCardElement;
  open?: boolean;
  title?: ReactNode;
  titleAs?: keyof typeof TITLE_CLASS;
  description?: ReactNode;
  actions?: ReactNode;
  padding?: SectionCardPadding;
  /** Pair it with `scroll-mt-*` in `className`. */
  id?: string;
  className?: string;
  "aria-label"?: string;
  /** Draws the resting shell for a `loading.tsx`, from the same class string. */
  pending?: boolean;
  children?: ReactNode;
}) {
  const Heading = titleAs;
  const hasHeader = title != null || description != null || actions != null;
  // A titled card names its region by a derived id. `useId` needs no client boundary; adding
  // `"use client"` would drag every staff panel into the bundle.
  const generatedId = useId();
  if (pending) {
    return <Tag className={sectionCardClass({ padding, className })}>{children}</Tag>;
  }
  // Prefixed so it is never a `Field`'s (React's ids start with `_`), with the title folded in:
  // `cacheComponents`' two passes each restart the server `useId` counter.
  const headingId = title != null ? `card-${generatedId}-${titleSlug(title)}` : undefined;
  return (
    <Tag
      {...(Tag === "details" ? { open } : {})}
      id={id}
      // A list item is named by its content; labelling it would announce the heading twice.
      aria-labelledby={headingId != null && Tag !== "li" ? headingId : undefined}
      aria-label={ariaLabel}
      className={sectionCardClass({ padding, className })}
    >
      {hasHeader ? (
        // `items-baseline`: the title and a control beside it share a line. A `none` card's header
        // takes the `md` inset.
        <div
          className={`flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 ${
            padding === "none" ? "px-4 pt-4 sm:px-5 sm:pt-5" : ""
          }`.trim()}
        >
          <div className="min-w-0">
            {title != null ? (
              <Heading id={headingId} className={`${TITLE_CLASS[titleAs]} text-balance`}>
                {title}
              </Heading>
            ) : null}
            {description != null ? (
              <p className="mt-1 max-w-2xl text-sm text-muted">{description}</p>
            ) : null}
          </div>
          {actions != null ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>
          ) : null}
        </div>
      ) : null}
      {/* The gap under the header belongs to the card, never a call site's `mt-*`. */}
      {hasHeader && children != null ? (
        <div className={padding === "none" ? "mt-2" : "mt-4"}>{children}</div>
      ) : (
        children
      )}
    </Tag>
  );
}
