import type { ReactNode } from "react";
import { EyebrowWayUp } from "@/components/EyebrowWayUp";
import { SkeletonLineBars, type SkeletonLines } from "@/components/ShopPageHeader";
import { formatShortDate, formatTimeRangeTz } from "@/lib/time/format";

/** The boat's name: its size and its line box, below `sm` and from it. */
const TRIP_TITLE_TYPE = "text-[23px] leading-[1.15] sm:text-[34px] sm:leading-[1.12]";

/** Where the title's row and the date row under it sit — the skeleton's too. */
const TRIP_TITLE_GAP = "mt-2";
const TRIP_META_GAP = "mt-1.5 sm:mt-2.5";
/** The date row's type, whose line box the skeleton's date bar is. */
const TRIP_META_TYPE = "text-[13px] sm:text-[15px]";

/**
 * The header every tab of a departure wears — Divers, Details, Check-in, Boat and Gear — and the
 * printed packet.
 */
export function TripPageHeader({
  trip,
  backLabel,
  locale,
  timeZone,
  badge,
  description,
  extraMeta,
  actions,
  actionsClassName,
  price,
  daySpan,
  facts,
  className,
  stackActionsOnPhone = false,
}: {
  trip: { title: string; startsAt: Date; endsAt: Date };
  /** The manifest retains a way out when boat mode hides global navigation. */
  backLabel?: string;
  locale: string;
  /** The shop's own zone — never the host's. See `src/lib/time/format.ts`. */
  timeZone: string;
  /** How full the boat is, or that the trip is cancelled. */
  badge?: ReactNode;
  description?: string;
  /** Rows below the date line that belong to this surface's reading of the trip. */
  extraMeta?: ReactNode;
  actions?: ReactNode;
  /** Surface-owned visibility, such as the manifest's phone-only emergency door. */
  actionsClassName?: string;
  /** Below `sm`, the actions take a row of their own after the facts. */
  stackActionsOnPhone?: boolean;
  /** Optional fare shown with the departure's date and time. */
  price?: ReactNode;
  /**
   * "3 days · Fri, Oct 23 – Sun, Oct 25" for a departure meeting on more than
   * one day, in place of the first day's date and hours (item 26).
   */
  daySpan?: string;
  /**
   * The trip's facts in one line, already worded: date, time, boat and where
   * to meet (the Trip page's header, ADR 20261117-trip-page-clock). In place
   * of the date and price.
   */
  facts?: readonly string[];
  /** Allows a surface to tighten the space after its masthead when needed. */
  className?: string;
}) {
  // **Two doors on a phone follow the facts** (`stackActionsOnPhone`).
  const row = backLabel ? "row-start-2" : "row-start-1";
  const smRow = backLabel ? "sm:row-start-2" : "sm:row-start-1";
  const actionSlot = actions ? (
    <div
      className={`flex flex-wrap items-center gap-x-1 gap-y-2 ${
        stackActionsOnPhone
          ? `order-last mt-3 sm:order-none sm:col-start-2 sm:mt-0 ${smRow}`
          : `col-start-2 ${row}`
      } ${actionsClassName ?? ""}`}
    >
      {actions}
    </div>
  ) : null;

  return (
    <header
      className={`grid ${
        stackActionsOnPhone
          ? "grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-x-8"
          : "grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 sm:gap-x-8"
      } ${className ?? "mb-8"}`}
    >
      {backLabel ? (
        <div className="col-span-full">
          <EyebrowWayUp>{backLabel}</EyebrowWayUp>
        </div>
      ) : null}
      <h1
        className={`${backLabel ? TRIP_TITLE_GAP : ""} min-w-0 ${TRIP_TITLE_TYPE} font-semibold tracking-tight text-balance`}
      >
        {trip.title}
      </h1>
      {actionSlot}
      <div
        className={`${TRIP_META_GAP} flex flex-wrap items-center gap-x-3 gap-y-2 col-span-full ${TRIP_META_TYPE} text-muted`}
      >
        {badge}
        {facts ? (
          <span>{facts.join(" · ")}</span>
        ) : (
          <span>
            {daySpan ?? (
              <>
                {formatShortDate(trip.startsAt, locale, timeZone)} ·{" "}
                {formatTimeRangeTz(trip.startsAt, trip.endsAt, locale, timeZone)}
              </>
            )}
            {price ? <span> · {price}</span> : null}
          </span>
        )}
      </div>
      {description ? (
        <p className="mt-2 max-w-2xl text-muted col-span-full">{description}</p>
      ) : null}
      {extraMeta ? (
        <div className="mt-2 flex flex-col gap-1.5 col-span-full">{extraMeta}</div>
      ) : null}
    </header>
  );
}

/** {@link TripPageHeader} drawn as bars, for a trip sub-page's `loading.tsx`. */
export function TripPageHeaderSkeleton({
  titleWidth = "w-64 max-w-full",
  titleLines = 1,
  badge = true,
  showBack = true,
  className = "mb-8",
}: {
  /** Tailwind width classes for the title bars. */
  titleWidth?: string;
  /** How many lines the boat's name wraps to — see `SkeletonLines`. */
  titleLines?: SkeletonLines;
  /** The header leads its date row with the capacity pill (every page but the manifest). */
  badge?: boolean;
  /** Whether the loaded header has the parent link. */
  showBack?: boolean;
  /** As on the header: the Trip page stacks it in the page's `space-y-10`. */
  className?: string;
}) {
  return (
    <div className={className}>
      {showBack ? <div className="h-4 w-16 rounded bg-surface-sunken" /> : null}
      <div className={showBack ? TRIP_TITLE_GAP : undefined}>
        <SkeletonLineBars
          lines={titleLines}
          height={`h-lh ${TRIP_TITLE_TYPE}`}
          width={titleWidth}
        />
      </div>
      <div className={`${TRIP_META_GAP} flex items-center gap-x-3 ${TRIP_META_TYPE}`}>
        {badge ? <div className="h-7 w-24 rounded-full bg-surface-sunken" /> : null}
        <div className="h-lh w-56 max-w-full rounded bg-surface-sunken" />
      </div>
    </div>
  );
}
