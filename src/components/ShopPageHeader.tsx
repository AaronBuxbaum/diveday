import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { FoldedPageTitle } from "@/components/chrome/FoldedPageTitle";
import { EyebrowWayUp } from "@/components/EyebrowWayUp";
import { tapTargetOverhangClass } from "@/components/ui/button";
import { placeholders } from "@/components/ui/by-place";
import { sectionCardClass } from "@/components/ui/card";
import { Bone, boneClass } from "@/components/ui/pending";
import { GREETING_TITLE_CLASS, PAGE_TITLE_CLASS } from "@/components/ui/typography";
import { bindTitleDash } from "@/lib/time/format";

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
export function EyebrowBackLink({
  href,
  children,
  className = "",
}: {
  href: string;
  children: ReactNode;
  /** Layout classes land on the wrapper, which is what the parent lays out; on the link they do nothing. */
  className?: string;
}) {
  return (
    <span className={`${EYEBROW_TAP_WRAPPER} ${className}`.trim()}>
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

function ResolvedShopPageHeader({
  eyebrow,
  returnTo,
  title,
  titlePrefix,
  titleEnd,
  description,
  descriptionIsCaption = false,
  meta,
  actions,
  brand,
  display = false,
  titleClassName = "",
  titleLang,
  /** "end" bottom-aligns actions with the title; "start" when actions can grow taller than the title. */
  align = "end",
}: {
  eyebrow?: string;
  /**
   * Below depth 1 the eyebrow links up, its href read off the URL by `EyebrowWayUp`. `returnTo` when a
   * query says the page came from elsewhere, or `null` for no way up (an embedded page).
   */
  returnTo?: string | null;
  title: string;
  titlePrefix?: React.ReactNode;
  /** One small control at the title row's end, such as a record's "⋯"; stays beside the name on a phone. */
  titleEnd?: React.ReactNode;
  description?: string;
  /** The description explains the page, so it hides below `sm`; leave it off when the description is content. */
  descriptionIsCaption?: boolean;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  /** Optional shop-owned identity shown above a public booking header. */
  brand?: {
    logoUrl?: string | null;
    tagline?: string | null;
    description?: string | null;
  };
  align?: "start" | "end";
  /** The greeting rung (`GREETING_TITLE_CLASS`) instead of the title rung — the shop home only. */
  display?: boolean;
  /** A page-specific title treatment, such as wrapping an unusually long word on phones. */
  titleClassName?: string;
  /** Language of the page title when it differs from the document language. */
  titleLang?: string;
}) {
  const hasBrand = Boolean(brand?.logoUrl || brand?.tagline || brand?.description);
  return (
    <header className="mb-8" data-device-text-page-header="">
      {/* From `sm`, a row with doors is a grid: the title's track is at least its longest word
          (`minmax(min-content, 1fr)`) and the doors fold only after the title has wrapped. */}
      <div
        className={`flex flex-col gap-5 ${
          actions
            ? "sm:grid sm:grid-cols-[minmax(min-content,1fr)_auto]"
            : "sm:flex-row sm:justify-between"
        } ${align === "start" ? "sm:items-start" : "sm:items-end"}`}
      >
        <div className="min-w-0">
          {hasBrand ? (
            <div className="mb-5 flex items-start gap-3">
              {brand?.logoUrl ? (
                // biome-ignore lint/performance/noImgElement: dynamic user-uploaded logo
                <img
                  src={brand.logoUrl}
                  alt=""
                  className="size-14 shrink-0 rounded-inset border border-border bg-surface object-cover"
                />
              ) : null}
              <div className="min-w-0">
                {brand?.tagline ? (
                  <p className="text-base font-medium text-foreground/90">{brand.tagline}</p>
                ) : null}
                {brand?.description ? (
                  <p className="mt-1 max-w-2xl text-sm text-muted">{brand.description}</p>
                ) : null}
              </div>
            </div>
          ) : null}
          {eyebrow ? <EyebrowWayUp returnTo={returnTo}>{eyebrow}</EyebrowWayUp> : null}
          {/* One size at every width: the page name is the biggest thing on a phone. `text-balance`
              for wrapped boat names. */}
          <div
            // The eyebrow's gap belongs to the row, so the name stays centred on the photo.
            className={
              titlePrefix || titleEnd
                ? `flex items-center gap-3${eyebrow ? " mt-2" : ""}`
                : undefined
            }
          >
            {titlePrefix}
            <h1
              // Fades under the bar so the heading and folded label never show twice
              // (ADR 20260907-nothing-from-nowhere, decision 5); only the staff shell acts on it.
              data-chrome-fold-title
              lang={titleLang}
              className={`min-w-0 font-brand-display ${display ? GREETING_TITLE_CLASS : PAGE_TITLE_CLASS}${eyebrow && !(titlePrefix || titleEnd) ? " mt-2" : ""}${titleClassName ? ` ${titleClassName}` : ""}`}
            >
              {bindTitleDash(title)}
            </h1>
            {titleEnd ? <div className="ms-auto shrink-0">{titleEnd}</div> : null}
          </div>
          {/* The same words, portalled into the staff bar to fold on scroll
              (ADR 20260907-nothing-from-nowhere); nothing on the storefront. */}
          <FoldedPageTitle title={title} />
          {description ? (
            <p
              className={`mt-2 max-w-2xl text-muted ${descriptionIsCaption ? "max-sm:hidden" : ""}`}
            >
              {description}
            </p>
          ) : null}
          {/* `empty:hidden`: a meta that renders nothing leaves no margin. */}
          {meta ? <div className="mt-3 empty:hidden">{meta}</div> : null}
        </div>
        {/* Below `sm` doors share the row in equal shares; only doors grow, not status pills. */}
        {/* Off the paper unless the actions are facts: a door is an instruction nobody can follow in print. */}
        {actions ? (
          <div className="flex shrink-0 flex-wrap gap-2 max-sm:[&>:is(a,button,form)]:grow">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}

/**
 * {@link ShopPageHeader} drawn as bars for a route's `loading.tsx`. The numbers are read off the
 * header above and must move with it:
 *   - `h-4` the eyebrow's line box (`leading-4`); `h-11` the `<h1>` (40 or the home's 44, one bar serves both)
 *   - `h-6` the description; `mt-2` after the eyebrow and before the description, `mt-3` before meta, `mb-8`
 *   - `mb-5` under the `brand` block.
 * Widths and line counts are the caller's.
 */
function PendingShopPageHeader({
  brand,
  eyebrow = true,
  titleWidth = "w-64",
  titleLines = 1,
  description,
  descriptionWidth = "w-80",
  descriptionLines = 1,
  descriptionIsCaption = false,
  meta,
  actions = false,
}: {
  /** The header carries `brand`: how many lines its tagline wraps to. */
  brand?: SkeletonLines;
  /** Pass `false` for a header with no eyebrow — the `<h1>` then loses its `mt-2`, same as the real one. */
  eyebrow?: boolean;
  /** Tailwind width classes for the title bar (e.g. `"w-72 max-w-full"`). */
  titleWidth?: string;
  /** How many lines the `<h1>` wraps to — see `SkeletonLines`. */
  titleLines?: SkeletonLines;
  /** Whether the header has a description line; required so no page draws a bar it does not have. */
  description: boolean;
  /** The header's `descriptionIsCaption`: the bar is absent below `sm` too. */
  descriptionIsCaption?: boolean;
  /** Tailwind width classes for the description bar. */
  descriptionWidth?: string;
  /** How many lines the description wraps to — see `SkeletonLines`. */
  descriptionLines?: SkeletonLines;
  /** Bars for a header that carries `meta` — the trip tabs' seat badge and date line. */
  meta?: React.ReactNode;
  /**
   * The header carries `actions`: `true` for one row, or rows wrapped on a phone, where they stack
   * under the title. From `sm` the skeleton holds the 48px door height beside the title.
   */
  actions?: boolean | number;
}) {
  const actionRows = actions === true ? 1 : actions === false ? 0 : actions;
  return (
    <div className={actionRows > 0 ? "mb-8 sm:min-h-12" : "mb-8"}>
      {brand ? (
        <div className="mb-5">
          <SkeletonLineBars lines={brand} height="h-6" width="w-80 max-w-full" />
        </div>
      ) : null}
      {eyebrow ? <Bone className="h-4 w-24" /> : null}
      <div className={eyebrow ? "mt-2" : undefined}>
        <SkeletonLineBars lines={titleLines} height="h-11" width={titleWidth} />
      </div>
      {description ? (
        <div className={descriptionIsCaption ? "mt-2 max-sm:hidden" : "mt-2"}>
          <SkeletonLineBars lines={descriptionLines} height="h-6" width={descriptionWidth} />
        </div>
      ) : null}
      {meta ? <div className="mt-3">{meta}</div> : null}
      {actionRows > 0 ? (
        <div className="mt-5 flex flex-col gap-2 sm:hidden">
          {placeholders(actionRows, () => (
            <Bone shape="control" className="h-12 w-full" />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The staff page header, or with `pending` the same header as bars (`PendingShopPageHeader`), so a
 * loading file never keeps a second component in step. Pending takes shape props, not words.
 */
export function ShopPageHeader(
  props: ({ pending?: false } & ComponentProps<typeof ResolvedShopPageHeader>) | PendingProps,
) {
  if (props.pending) {
    const { pending: _pending, ...bars } = props;
    return <PendingShopPageHeader {...bars} />;
  }
  const { pending: _resolved, ...header } = props;
  return <ResolvedShopPageHeader {...header} />;
}

type PendingProps = { pending: true } & ComponentProps<typeof PendingShopPageHeader>;

/** Lines a heading or description wraps to for `<ShopPageHeader pending>`: one count, or `{ base, sm }`. */
export type SkeletonLines = number | { base: number; sm: number };

/**
 * One box per line, each the line's own height and stacked with no gap, so N lines are N line-heights.
 * A second line's bar is inset `pt-1`. Also used by `<LegalDocument pending>` with `h-lh`.
 */
export function SkeletonLineBars({
  lines,
  height,
  width,
}: {
  lines: SkeletonLines;
  /**
   * The line box's height class: `h-11` a title, `h-6` a description, `h-5` a
   * `text-sm` line; or `h-lh`, one line of whatever type the bars' parent sets.
   */
  height: string;
  /** The bar's width classes. */
  width: string;
}) {
  const { base, sm } = typeof lines === "number" ? { base: lines, sm: lines } : lines;
  const bar = boneClass("line", width);
  return placeholders(Math.max(base, sm), (line) => {
    const onlyOneSide =
      line < base && line < sm ? "" : line < base ? " sm:hidden" : " max-sm:hidden";
    return line === 0 ? (
      <div className={`${height} ${bar}${onlyOneSide}`} />
    ) : (
      <div className={`${height} pt-1${onlyOneSide}`}>
        <div className={`h-full ${bar}`} />
      </div>
    );
  });
}

/**
 * Two subgrid rows, labels then figures (as `Field` in `ui/form.tsx`), so every figure starts on one
 * line even when a label wraps. Outside a grid it falls back to plain rows.
 */
function statRowsClass(inset: boolean) {
  return `grid row-span-2 grid-rows-subgrid ${inset ? "gap-y-0.5" : "gap-y-2"}`;
}

/** The raised tile's chrome, or the sunken inset's, around its two rows. */
function statTileClass(inset: boolean) {
  // The raised tile takes the card's own chrome (docs/design/forms-and-controls.md); `inset` has none.
  const rows = statRowsClass(inset);
  return inset
    ? `${rows} rounded-inset bg-surface-sunken px-4 py-3`
    : sectionCardClass({ className: rows });
}

/** The label's and the figure's type sizes, raised and inset — read by its pending face too. */
const STAT_LABEL_SIZE = { card: "text-sm", inset: "text-xs" } as const;
const STAT_FIGURE_SIZE = { card: "text-3xl", inset: "text-2xl" } as const;

/**
 * The one stat tile: a quiet label, the figure at headline size, an optional line under it. `tone`
 * colours the figure but never carries meaning alone. `card` on the page, `inset` inside a card.
 * `definition` renders `<dt>`/`<dd>` inside a `<dl>`.
 */
function ResolvedShopStat({
  label,
  value,
  detail,
  comparison,
  tone = "default",
  variant = "card",
  definition = false,
  celebrate = false,
  linkHref,
  linkLabel,
}: {
  label: string;
  value: string | number;
  detail?: string;
  /** A baseline reading ("vs last August"), separate from `detail` so each translates on its own. */
  comparison?: string;
  tone?: "default" | "primary" | "warning" | "success";
  /** `card` on the page; `inset` (sunken, chrome-less) inside an existing card. */
  variant?: "card" | "inset";
  /** Render label/value as `<dt>`/`<dd>` — the tile must then sit in a `<dl>`. */
  definition?: boolean;
  /** Mark a finished state (e.g. every waiver in) with a success check + words. */
  celebrate?: boolean;
  /** One quiet jump to the surface behind the number (e.g. Reports' revenue → Orders). */
  linkHref?: string;
  linkLabel?: string;
}) {
  // The -strong feedback tokens: the raw hues fall under AA on the sunken inset tile
  // (docs/design/forms-and-controls.md has the table).
  const toneClass =
    tone === "primary"
      ? "text-primary"
      : tone === "warning"
        ? "text-warning-strong"
        : tone === "success"
          ? "text-success-strong"
          : "text-foreground";

  const Label = definition ? "dt" : "p";
  const Value = definition ? "dd" : "p";
  const inset = variant === "inset";
  const valueClass = `font-semibold tracking-tight tabular-nums ${STAT_FIGURE_SIZE[variant]} ${toneClass}`;

  return (
    <div className={statTileClass(inset)}>
      <Label className={`${STAT_LABEL_SIZE[variant]} font-medium text-muted`}>{label}</Label>
      {definition ? (
        <Value className={valueClass}>
          {value}
          {/* In definition mode the detail and link live inside the <dd>: a <dl> group holds only <dt>/<dd>. */}
          {statDetail({ detail, comparison, celebrate, linkHref, linkLabel })}
        </Value>
      ) : (
        // One row: a third child would open a track the neighbours lack.
        <div>
          <Value className={valueClass}>{value}</Value>
          {statDetail({ detail, comparison, celebrate, linkHref, linkLabel })}
        </div>
      )}
    </div>
  );
}

function statDetail({
  detail,
  comparison,
  celebrate,
  linkHref,
  linkLabel,
}: {
  detail?: string;
  comparison?: string;
  celebrate: boolean;
  linkHref?: string;
  linkLabel?: string;
}) {
  return (
    <>
      {detail ? (
        <span
          className={`mt-2 flex items-center gap-1.5 text-sm font-normal tracking-normal ${
            celebrate ? "text-success-strong" : "text-muted"
          }`}
        >
          {celebrate ? (
            <svg
              aria-hidden="true"
              viewBox="0 0 20 20"
              fill="currentColor"
              className="size-4 shrink-0"
            >
              <path
                fillRule="evenodd"
                d="M16.7 5.3a1 1 0 0 1 0 1.4l-7.5 7.5a1 1 0 0 1-1.4 0l-3.5-3.5a1 1 0 1 1 1.4-1.4l2.8 2.8 6.8-6.8a1 1 0 0 1 1.4 0Z"
                clipRule="evenodd"
              />
            </svg>
          ) : null}
          {detail}
        </span>
      ) : null}
      {/* One step quieter than `detail`. */}
      {comparison ? (
        <span className="mt-1 block text-sm tracking-normal text-muted tabular-nums">
          {comparison}
        </span>
      ) : null}
      {linkHref && linkLabel ? (
        <Link
          href={linkHref}
          className="mt-2 inline-block text-sm font-medium tracking-normal text-primary hover:underline"
        >
          {linkLabel}
        </Link>
      ) : null}
    </>
  );
}

/** The stat tile, or with `pending` the same tile as bars sized from its own rows, subgridded like the tile. */
export function ShopStat(
  props: ({ pending?: false } & ComponentProps<typeof ResolvedShopStat>) | { pending: true },
) {
  if (props.pending) {
    return (
      <div className={statTileClass(false)}>
        <Bone className={`h-lh ${STAT_LABEL_SIZE.card} w-16`} />
        <Bone className={`h-lh ${STAT_FIGURE_SIZE.card} w-12`} />
      </div>
    );
  }
  const { pending: _resolved, ...stat } = props;
  return <ResolvedShopStat {...stat} />;
}
