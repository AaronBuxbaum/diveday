import Link from "next/link";
import type { ReactNode } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { sectionCardClass } from "@/components/ui/card";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { StatusMark } from "@/components/ui/StatusMark";
import type { TripMoney } from "@/features/money/trip-money";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  formatMoneyCents,
  formatTime,
  formatTimeRange,
  formatWeekdayTime,
} from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { recordDiveNotMadeAction, undoDiveNotMadeAction } from "../../dive-not-made-actions";
import { diveLogHash } from "../TripDiveRecord";
import {
  CARD_INSET,
  FACT_GRID,
  type Fact,
  FactCells,
  FactList,
  QUIET_ACTION as LINK,
  REMEDY_ACTION,
  TripCard,
} from "../trip-ink";
import type { WaterStanding, WaterStop } from "../water-standing";
import type { CloseOutItem } from "../wrapped-close-out";
import type { WrappedRecords } from "../wrapped-records";
import type { PanelReader } from "./panel-reader";

function listOf(locale: string, items: readonly string[]): string {
  return cachedListFormat(locale, { style: "long", type: "conjunction" }).format(items);
}

/** **Close out**: each thing left, with the one door that closes it. */
export function CloseOutCard({
  items,
  notMadeDive = null,
  shopSlug,
  tripId,
  locale,
  t,
}: {
  items: readonly CloseOutItem[];
  /** The dive this viewer may record not made, or null (`notMadeOfferFor`, crew only). */
  notMadeDive?: number | null;
  shopSlug: string;
  tripId: string;
} & Omit<PanelReader, "timeZone">) {
  if (items.length === 0) return null;
  const trip = (...rest: string[]) => shopPath(shopSlug, "trips", tripId, ...rest);
  const row = (
    item: CloseOutItem,
  ): { title: string; sub: string | null; href: string; fix: string } => {
    switch (item.kind) {
      case "rollCall":
        return {
          title: t(
            item.dive > 0
              ? "trips.clock.wrapped.rollCallOpen"
              : "trips.clock.wrapped.aboardNotBack",
          ),
          sub: listOf(locale, item.names),
          href: `${trip("manifest")}?checkpoint=${item.dive > 0 ? `after_dive_${item.dive}` : "departure"}`,
          fix: t("trips.clock.water.openRollCall"),
        };
      case "noRollCall":
        return {
          title: t("trips.clock.wrapped.noRollCall"),
          sub: null,
          href: trip("manifest"),
          fix: t("trips.clock.water.openRollCall"),
        };
      case "flySafe":
        // Resolved on Today, where the shop-wide list and its taps are.
        return {
          title: t("trips.flySafeFollowUp.heading"),
          sub: listOf(locale, item.names),
          href: `${shopPath(shopSlug)}#fly-safe-follow-up`,
          fix: t("trips.clock.wrapped.followUp"),
        };
      case "rentals":
        return {
          title: t("trips.clock.wrapped.rentals", { count: item.count }),
          sub: listOf(locale, item.names),
          href: `${trip("prep")}#back-from-boat-heading`,
          fix: t("trips.clock.wrapped.markReturned"),
        };
      case "noLog":
        return {
          title: t("trips.clock.wrapped.noLog", { dive: item.dive }),
          sub: item.site,
          href: diveLogHash(item.dive),
          fix: t("trips.clock.wrapped.logDive", { dive: item.dive }),
        };
      case "draftReport":
        return {
          title: t("trips.clock.wrapped.draftReport"),
          sub: t("trips.clock.wrapped.writtenBy", { name: item.by }),
          href: trip("incidents", item.id),
          fix: t("trips.clock.wrapped.finishReport"),
        };
    }
  };
  return (
    <ul
      data-close-out=""
      className={`${sectionCardClass({ padding: "none" })} divide-y divide-border`}
    >
      {items.map((item) => {
        const { title, sub, href, fix } = row(item);
        return (
          <li
            key={
              item.kind === "noLog"
                ? `log-${item.dive}`
                : item.kind === "draftReport"
                  ? item.id
                  : item.kind
            }
            // Wraps: an armed "Dive 2 not made" confirm is wider than the row leaves it, and
            // squeezed beside it the names would stand one letter to a line.
            className={`flex flex-wrap items-start gap-x-3 gap-y-2 py-3 sm:items-center ${CARD_INSET}`}
          >
            <StatusMark variant="danger" size="md" className="mt-0.5 sm:mt-0" />
            <div className="min-w-0 flex-1 basis-40">
              <p className="font-semibold">{title}</p>
              {sub ? <p className="text-sm text-muted [overflow-wrap:anywhere]">{sub}</p> : null}
            </div>
            <div className="ms-auto flex max-w-full shrink-0 flex-col items-end gap-1">
              <Link href={href} className={`${REMEDY_ACTION} shrink-0`}>
                {fix}
              </Link>
              {item.kind === "rollCall" && notMadeDive !== null && item.dive === notMadeDive ? (
                <form action={recordDiveNotMadeAction.bind(null, tripId)}>
                  <input type="hidden" name="dive" value={notMadeDive} />
                  <InlineConfirm
                    triggerLabel={t("trips.clock.wrapped.notMadeAction", { dive: notMadeDive })}
                    message={t("trips.clock.wrapped.notMadeConfirm", { dive: notMadeDive })}
                    confirmLabel={t("trips.clock.wrapped.notMadeAction", { dive: notMadeDive })}
                    cancelLabel={t("words.dismiss.neverMind")}
                    pendingLabel={t("words.busy.saving")}
                    triggerClassName={LINK}
                    confirmClassName={REMEDY_ACTION}
                  />
                </form>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

type IncidentLines = {
  /** The reports this viewer may read (`listTripIncidentReports`). */
  reports: readonly { id: string; status: string; createdByName: string }[];
};

/** Each incident report's door. */
function incidentValue(
  { reports }: IncidentLines,
  { shopSlug, tripId, t }: { shopSlug: string; tripId: string; t: StaffTranslator },
): ReactNode {
  return (
    <span className="flex flex-col items-start gap-1">
      {reports.map((report) => (
        <Link
          key={report.id}
          href={shopPath(shopSlug, "trips", tripId, "incidents", report.id)}
          className={LINK}
        >
          {t(
            report.status === "filed"
              ? "trips.clock.wrapped.reportFiled"
              : "trips.clock.wrapped.reportDraft",
            {
              name: report.createdByName,
            },
          )}
        </Link>
      ))}
    </span>
  );
}

/**
 * **The incident reports this viewer may read, one row** ("Incidents · Draft · Ana"), drawn only
 * when there is one.
 */
export function IncidentsLine({
  incidents,
  shopSlug,
  tripId,
  t,
}: {
  incidents: IncidentLines;
  shopSlug: string;
  tripId: string;
  t: StaffTranslator;
}) {
  if (incidents.reports.length === 0) return null;
  return (
    <TripCard>
      <FactList
        inset
        facts={[
          {
            key: "incidents",
            id: "incidents",
            label: t("trips.clock.wrapped.incidents"),
            value: incidentValue(incidents, { shopSlug, tripId, t }),
          },
        ]}
      />
    </TripCard>
  );
}

function diveFact(
  stop: Extract<WaterStop, { kind: "dive" }>,
  {
    depth,
    mayUndoNotMade,
    tripId,
    locale,
    timeZone,
    t,
  }: PanelReader & {
    depth: (meters: number) => string;
    mayUndoNotMade: boolean;
    tripId: string;
  },
): Fact {
  const { logged, count } = stop;
  const value = [
    stop.site,
    logged?.enteredAt && logged.exitedAt
      ? formatTimeRange(logged.enteredAt, logged.exitedAt, locale, timeZone)
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  // Recorded not made: its own value, with who and when beneath, never as a count.
  const notMade = count ? null : (stop.notMade ?? null);
  const detail = [
    notMade
      ? t("trips.clock.wrapped.notMadeBy", {
          name: notMade.by,
          // A record from another day names it, so yesterday's never reads
          // as this morning's (a page read the day after, a liveaboard).
          time:
            calendarDateInTimezone(notMade.at, timeZone) ===
            calendarDateInTimezone(nowDate(), timeZone)
              ? formatTime(notMade.at, locale, timeZone)
              : formatWeekdayTime(notMade.at, locale, timeZone),
        })
      : null,
    count || notMade ? null : t("trips.clock.wrapped.notCounted"),
    logged || !value || notMade ? null : t("trips.clock.wrapped.notLogged"),
    logged?.maxDepthMeters != null
      ? t("trips.clock.wrapped.deepest", { depth: depth(logged.maxDepthMeters) })
      : null,
    count?.complete && count.at
      ? t("trips.clock.wrapped.countedBack", { time: formatTime(count.at, locale, timeZone) })
      : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    key: `dive-${stop.dive}`,
    label: t("trips.clock.water.dive", { dive: stop.dive }),
    value: notMade
      ? t("trips.clock.wrapped.notMade")
      : value || (logged ? t("trips.clock.wrapped.none") : t("trips.clock.wrapped.notLogged")),
    detail: detail || null,
    action:
      notMade && mayUndoNotMade ? (
        <form action={undoDiveNotMadeAction.bind(null, tripId)}>
          <input type="hidden" name="dive" value={stop.dive} />
          <SubmitButton pendingLabel={t("words.busy.saving")} className={LINK}>
            {t("trips.clock.wrapped.notMadeUndo")}
          </SubmitButton>
        </form>
      ) : null,
  };
}

function aboardFacts(
  records: WrappedRecords | undefined,
  { shopSlug, tripId, t }: { shopSlug: string; tripId: string; t: StaffTranslator },
): Fact[] {
  if (!records) return [];
  const rows: Fact[] = [];
  if (records.seen) {
    const { dive } = records.seen;
    rows.push({
      key: "seen",
      label: t("trips.clock.wrapped.seen"),
      value: t("trips.clock.wrapped.species", { count: records.seen.species }),
      action: (
        <Link
          href={`${shopPath(shopSlug, "trips", tripId, "manifest")}${dive ? `?checkpoint=after_dive_${dive}` : ""}`}
          className={LINK}
        >
          {t("trips.clock.water.openRollCall")}
        </Link>
      ),
    });
  }
  if (records.leftAboard) {
    rows.push({
      key: "leftAboard",
      label: t("desk.lostFound.heading"),
      value: t("trips.clock.wrapped.items", { count: records.leftAboard.count }),
      // Under More, which opens for it.
      action: (
        <a href="#found-aboard" className={LINK}>
          {t("trips.about.view")}
        </a>
      ),
    });
  }
  return rows;
}

/**
 * **What happened**, one block: each dive as recorded (site, times, deepest, when its count
 * closed), opening in place to its log once its count has begun; then the incident reports,
 * no-shows and turn-aways.
 */
export function WhatHappenedCard({
  standing,
  depth,
  logRow,
  incidents,
  noShows,
  turnedAway,
  print,
  records,
  mayUndoNotMade = false,
  shopSlug,
  tripId,
  locale,
  timeZone,
  t,
}: {
  standing: WaterStanding;
  depth: (meters: number) => string;
  /** The dive's row opening to its log, or null for a dive with no count begun. */
  logRow: (dive: number, row: ReactNode) => ReactNode;
  incidents: IncidentLines;
  noShows: readonly string[];
  turnedAway: readonly string[];
  print: ReactNode;
  /** What was seen and left aboard (`wrappedRecords`); absent, no rows. */
  records?: WrappedRecords;
  /** This viewer is on the departure's crew, so may undo a dive recorded not made. */
  mayUndoNotMade?: boolean;
  shopSlug: string;
  tripId: string;
} & PanelReader) {
  const none = t("trips.clock.wrapped.none");
  const dives = standing.timeline.flatMap((stop) =>
    stop.kind === "dive"
      ? [
          {
            dive: stop.dive,
            row: diveFact(stop, { depth, mayUndoNotMade, tripId, locale, timeZone, t }),
          },
        ]
      : [],
  );
  const rows: Fact[] = [];
  if (incidents.reports.length > 0) {
    rows.push({
      key: "incidents",
      id: "incidents",
      label: t("trips.clock.wrapped.incidents"),
      value: incidentValue(incidents, { shopSlug, tripId, t }),
    });
  }
  rows.push({
    key: "no-shows",
    label: t("trips.clock.wrapped.noShows"),
    value: noShows.length > 0 ? listOf(locale, noShows) : none,
  });
  if (turnedAway.length > 0) {
    rows.push({
      key: "turned-away",
      label: t("trips.clock.wrapped.turnedAway"),
      value: listOf(locale, turnedAway),
    });
  }
  rows.push(...aboardFacts(records, { shopSlug, tripId, t }));
  return (
    <TripCard
      heading={t("trips.clock.wrapped.whatHappened")}
      headingId="what-happened-heading"
      aside={print}
      data={{ "data-what-happened": "" }}
    >
      <ul className="divide-y divide-border">
        {dives.map(({ dive, row }) => {
          // A dive whose count has begun opens in place to its log.
          const opens = logRow(
            dive,
            <span className={FACT_GRID}>
              <FactCells {...row} />
            </span>,
          );
          return (
            <li key={row.key} data-dive-row={dive}>
              {opens ?? <FactList facts={[row]} inset />}
            </li>
          );
        })}
        {rows.map((row) => (
          <li key={row.key}>
            <FactList facts={[row]} inset />
          </li>
        ))}
      </ul>
    </TripCard>
  );
}

/**
 * **Money**: what this departure collected, what of it was rental gear, and what its seats still
 * owe, from the payments already recorded (`getTripMoney`); on a cancelled trip, only what was
 * collected.
 */
export function MoneyCard({
  money,
  cancelled,
  locale,
  t,
}: { money: TripMoney; cancelled: boolean } & Omit<PanelReader, "timeZone">) {
  const amount = (cents: number) => formatMoneyCents(cents, money.currency, locale);
  // A trip that never sailed owes the shop nothing and rented nothing: what
  // came in is what its refunds are about (the call-off record holds them).
  const rows = [
    {
      key: "collected",
      label: t("trips.clock.wrapped.collected"),
      value: amount(money.collectedCents),
    },
    {
      key: "rentals",
      label: t("trips.clock.wrapped.rentalsLabel"),
      value:
        money.rentalGuests > 0
          ? t("trips.clock.wrapped.rentalGuests", {
              amount: amount(money.rentalCents),
              count: money.rentalGuests,
            })
          : t("trips.clock.wrapped.none"),
    },
    {
      key: "owed",
      label: t("trips.clock.wrapped.owed"),
      value: money.owedCents > 0 ? amount(money.owedCents) : t("trips.clock.wrapped.nothingOwed"),
    },
  ].filter((row) => !cancelled || row.key === "collected");
  return (
    <TripCard
      heading={t("trips.clock.wrapped.money")}
      headingId="money-heading"
      data={{ "data-money": "" }}
    >
      <FactList
        inset
        facts={rows.map((row) => ({
          ...row,
          value: <span className="tabular-nums">{row.value}</span>,
        }))}
      />
    </TripCard>
  );
}
