import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { groupLabelClass } from "@/components/ui/group-label";
import { FIGURE_LARGE_CLASS } from "@/components/ui/typography";
import type { DiverTranslator } from "@/i18n/messages";

/**
 * **The next boat with space, as a bookable object** — ADR 20260827-clearwater-surface-language,
 * decision 8, renamed to what it has always shown by ADR 20260904-reef-all-the-way-down.
 */
export function NextBoatCard({
  href,
  when,
  time,
  title,
  description,
  spots,
  price,
  skipped = 0,
  firstSkippedTime,
  filtered = false,
  flat = false,
  t,
}: {
  /** The trip page's booking anchor. */
  href: string;
  /** "Aug 27", or the relative day word when the boat leaves today or tomorrow. */
  when: string;
  time: string;
  title: string;
  /** The shop's own line about this departure — the one detail line the card keeps. */
  description: string | null;
  /** Already-worded capacity ("5 spots left"); this card only renders for a boat with room. */
  spots: string;
  /** Already-formatted money, or null for a departure with no price set. */
  price: string | null;
  /** How many earlier departures this card stepped over because they are full. */
  skipped?: number;
  /** The first skipped boat's departure time, in the shop's own zone. */
  firstSkippedTime?: string;
  /**
   * The reader has narrowed the board — a lens, a trip type, `?hasSpace=1`, or
   * `?canDive=…&hideAbove=1` — so this card is the next bookable boat *in that
   * view*, not the shop's next. The eyebrow says so.
   */
  filtered?: boolean;
  /**
   * Full width, under a shop name with nothing beside it: the facts on the left and the button on
   * the right from `md` up, one strip rather than a 230px card stretched across the page.
   */
  flat?: boolean;
  t: DiverTranslator;
}) {
  // One derivation, used for the region's accessible name and for the visible
  // eyebrow, so the two can never drift apart.
  const eyebrow = t(
    filtered ? "schedule.nextWithSpace.eyebrowFiltered" : "schedule.nextWithSpace.eyebrow",
  );
  return (
    <SectionCard
      as="section"
      aria-label={eyebrow}
      className={`flex h-full flex-col gap-4 ${flat ? "md:flex-row md:items-center md:gap-8" : ""}`}
    >
      <div className="min-w-0 flex-1">
        <p className={groupLabelClass("primary")}>{eyebrow}</p>
        <div className={flat ? "mt-1 flex flex-wrap items-baseline gap-x-4" : undefined}>
          <p className={`${flat ? "" : "mt-2 "}${FIGURE_LARGE_CLASS}`}>
            {time}
            <span className="ms-2 text-lg font-medium text-muted">{when}</span>
          </p>
          <h2 className={`${flat ? "" : "mt-1 "}text-lg font-medium text-pretty`}>{title}</h2>
        </div>
        {description ? (
          <p className={`${flat ? "mt-1 line-clamp-1" : "mt-2 line-clamp-2"} text-sm text-muted`}>
            {description}
          </p>
        ) : null}
        <p className="mt-3 flex flex-wrap items-baseline gap-x-2 text-sm tabular-nums">
          <span className="font-medium">{spots}</span>
          {price ? (
            <>
              {" "}
              <span className="flex items-baseline gap-x-2 text-muted">
                <span aria-hidden="true">·</span>{" "}
                <span>
                  {price} {t("common.perDiver")}
                </span>
              </span>
            </>
          ) : null}
          {skipped > 0 ? (
            <>
              {" "}
              <span className="flex items-baseline gap-x-2 text-muted">
                <span aria-hidden="true">·</span>{" "}
                <span>
                  {t("schedule.nextWithSpace.earlierFull", {
                    count: skipped,
                    time: firstSkippedTime ?? "",
                  })}
                </span>
              </span>
            </>
          ) : null}
        </p>
      </div>
      <Link
        href={href}
        className={buttonClass({
          variant: "primary",
          className: flat ? "w-full md:w-auto md:shrink-0 md:px-8" : "w-full",
        })}
      >
        {t("schedule.shopfront.bookThisBoat")}
      </Link>
    </SectionCard>
  );
}
