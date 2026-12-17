import type { PaletteAct, PaletteAnswerView } from "@/lib/platform/search-results";

export type { PaletteAnswerView } from "@/lib/platform/search-results";

import {
  pointingLabelCopy,
  readinessBlockerText,
  readinessStatusText,
} from "@/i18n/readiness-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { type BlockerFix, blockerFixFor } from "@/lib/boarding/blockers";
import type { ReadinessBlocker, ReadinessStatus } from "@/lib/boarding/readiness";
import { formatTypedDate, readTypedDate } from "@/lib/people/forgiving-fields";
import { resolveCopy } from "@/lib/platform/copy";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { formatShortDate, formatTime } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";

/**
 * Ask it, and it answers (ADR 20260906-before-you-ask): when a query names one diver, day or departure,
 * the first row is an answer card whose act comes from `blockerFixFor`. The palette never mutates: every
 * act is a door onto the page that does the work.
 */

export type PaletteNaming =
  | { kind: "diver"; personId: string; fullName: string }
  | { kind: "day"; date: CalendarDate }
  | { kind: "departure"; tripId: string }
  | null;

/** A day first ("sat" is a day before a surname); then exactly one diver and no departure, or the reverse. */
export function paletteQueryNames(input: {
  query: string;
  today: CalendarDate;
  locale: string;
  divers: readonly { id: string; fullName: string }[];
  trips: readonly { id: string }[];
}): PaletteNaming {
  const query = input.query.trim();
  if (query.length < 2) return null;
  const day = readTypedDate(query, input.today, input.locale);
  if (day) return { kind: "day", date: day.canonical };
  const [diver] = input.divers;
  if (diver && input.divers.length === 1 && input.trips.length === 0) {
    return { kind: "diver", personId: diver.id, fullName: diver.fullName };
  }
  const [trip] = input.trips;
  if (trip && input.trips.length === 1 && input.divers.length === 0) {
    return { kind: "departure", tripId: trip.id };
  }
  return null;
}

export type PaletteAnswerFacts =
  | {
      kind: "diver";
      personId: string;
      fullName: string;
      next: {
        bookingId: string;
        tripId: string;
        tripTitle: string;
        startsAt: Date;
        status: ReadinessStatus;
        blockers: readonly ReadinessBlocker[];
      } | null;
    }
  | {
      kind: "day";
      date: CalendarDate;
      departures: number;
      divers: number;
      crew: readonly string[];
    }
  | {
      kind: "departure";
      tripId: string;
      title: string;
      startsAt: Date;
      booked: number;
      capacity: number;
      blocked: number;
    };

export function paletteAnswerView(
  facts: PaletteAnswerFacts,
  ctx: { shopSlug: string; locale: string; timeZone: string; t: StaffTranslator },
): PaletteAnswerView {
  const { shopSlug, locale, timeZone, t } = ctx;
  const root = `/shop/${shopSlug}`;
  switch (facts.kind) {
    case "diver": {
      const record = {
        label: t("shared.commandPalette.answer.openRecord", { name: facts.fullName }),
        href: `${root}/divers/${facts.personId}`,
      };
      if (!facts.next) {
        return {
          kind: "diver",
          title: facts.fullName,
          lines: [t("shared.commandPalette.answer.noDeparture")],
          act: record,
          more: null,
        };
      }
      const fix: BlockerFix | null = blockerFixFor(facts.next.blockers, {
        shopSlug,
        tripId: facts.next.tripId,
        personId: facts.personId,
        bookingId: facts.next.bookingId,
        fullName: facts.fullName,
      });
      const primary = facts.next.blockers[0];
      // The palette never sends: a waiver fix is a door to the roster row.
      const act: PaletteAct = fix
        ? fix.label.how === "send"
          ? { label: t("shared.commandPalette.answer.openRoster"), href: fix.href }
          : {
              label: resolveCopy(t, pointingLabelCopy(fix.label.target, fix.label.fullName)),
              href: fix.href,
            }
        : record;
      return {
        kind: "diver",
        title: t("shared.commandPalette.answer.diverOn", {
          name: facts.fullName,
          time: formatTime(facts.next.startsAt, locale, timeZone),
          day: formatShortDate(facts.next.startsAt, locale, timeZone),
          trip: facts.next.tripTitle,
        }),
        lines: [
          primary
            ? `${readinessStatusText(t, facts.next.status)} · ${readinessBlockerText(t, primary)}`
            : readinessStatusText(t, facts.next.status),
        ],
        act,
        more: act.href === record.href ? null : record,
      };
    }
    case "day": {
      const day = formatTypedDate(facts.date, locale);
      const board = `${root}/schedule/board?date=${facts.date}`;
      return {
        kind: "day",
        title: day,
        lines: [
          facts.departures === 0
            ? t("shared.commandPalette.answer.dayNothing")
            : t("shared.commandPalette.answer.dayCounts", {
                departures: facts.departures,
                divers: facts.divers,
              }),
          ...(facts.crew.length > 0
            ? [cachedListFormat(locale, { style: "long", type: "conjunction" }).format(facts.crew)]
            : []),
        ],
        act: { label: t("shared.commandPalette.answer.openDay", { day }), href: board },
        more: {
          label: t("shared.commandPalette.answer.addDeparture"),
          href: `${board}&add=1`,
        },
      };
    }
    case "departure":
      return {
        kind: "departure",
        title: `${formatTime(facts.startsAt, locale, timeZone)} ${facts.title}`,
        lines: [
          `${formatShortDate(facts.startsAt, locale, timeZone)} · ${t(
            "shared.commandPalette.answer.departureSeats",
            { booked: facts.booked, capacity: facts.capacity, blocked: facts.blocked },
          )}`,
        ],
        act: {
          label: t("shared.commandPalette.answer.openRoster"),
          href: `${root}/trips/${facts.tripId}`,
        },
        more: {
          label: t("shared.commandPalette.answer.openManifest"),
          href: `${root}/trips/${facts.tripId}/manifest`,
        },
      };
  }
}
