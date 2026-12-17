import { and, asc, desc, eq, gt, isNull, lte, ne } from "drizzle-orm";
import { recapTokenFor } from "@/db/after-the-dive/recap-links";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { bookingAddress } from "@/db/bookings/booking-address";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import type { AppDb } from "@/db/client";
import { sendAndRecordNotification } from "@/db/messages/notifications";
import {
  bookings,
  includingRemoved,
  people,
  peopleWithRemoved,
  priorVisits,
  shops,
  trips,
} from "@/db/schema/index";
import { diveDay, numberedDiveDay } from "@/db/trips/dive-days";
import { seatNotCancelled } from "@/db/trips/trips";

import type { DiverLocale } from "@/i18n/settings";
import { RECAP_TOKEN_MAX_AGE_MS } from "@/lib/after-the-dive/recap-links";
import { readinessLinkPath } from "@/lib/bookings/booking-capabilities";
import {
  notificationProviderSignal,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { diveDayOrdinal } from "@/lib/people/prior-visits";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";

/** A regular's other days with the shop (H-20261014-other-days-send-fresh, ADR 20261016-fresh-link-per-booking-row). Listed only on a link mailed to the contact on file. */

const YOUR_DAYS_PAST_LIMIT = 6;

type YourDay = {
  bookingId: string;
  startsAt: Date;
  title: string;
  dayNumber: number | null;
};

export type YourDays = { upcoming: YourDay[]; past: YourDay[] };

const NONE: YourDays = { upcoming: [], past: [] };

/** Empty outside this shop, for an erased person, or with no email on file (a row would promise an impossible send). */
export async function listYourDays(
  db: AppDb,
  input: { shopId: string; bookingId: string; now?: Date },
): Promise<YourDays> {
  const now = input.now ?? nowDate();
  const [own] = await db
    .select({
      personId: bookings.personId,
      email: bookingAddress(people),
      timezone: shops.timezone,
    })
    .from(bookings)
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(
      and(
        eq(bookings.id, input.bookingId),
        eq(bookings.shopId, input.shopId),
        isNull(people.anonymizedAt),
      ),
    )
    .limit(1);
  if (!own?.email) return NONE;

  const mine = and(eq(bookings.shopId, input.shopId), eq(bookings.personId, own.personId));
  const [upcoming, divedDays, imported] = await Promise.all([
    db
      .select({ bookingId: bookings.id, startsAt: trips.startsAt, title: trips.title })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(
        and(
          mine,
          ne(bookings.id, input.bookingId),
          seatNotCancelled,
          // A held seat matched this person on a guess.
          isNull(bookings.identityUnconfirmedAt),
          eq(trips.status, "scheduled"),
          gt(trips.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
        ),
      )
      .orderBy(asc(trips.startsAt), asc(trips.title), asc(bookings.id)),
    // By the recap's rule (`numberedDiveDay`): diver seats only, never a held one.
    db
      .select({ bookingId: bookings.id, startsAt: trips.startsAt, title: trips.title })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(and(mine, numberedDiveDay(trips), lte(trips.startsAt, now)))
      .orderBy(asc(trips.startsAt), asc(trips.title), asc(bookings.id)),
    db
      .select({ visitedOn: priorVisits.visitedOn, statusLabel: priorVisits.statusLabel })
      .from(priorVisits)
      .where(and(eq(priorVisits.shopId, input.shopId), eq(priorVisits.personId, own.personId))),
  ]);

  // The recap's own count (`diveDayOrdinal`), so a row and its recap agree.
  const diveDayStarts = divedDays.map((day) => day.startsAt);
  const past = divedDays
    .filter((day) => day.bookingId !== input.bookingId)
    .map((day) => ({
      ...day,
      dayNumber: diveDayOrdinal({
        diveDayStarts,
        visits: imported,
        timezone: own.timezone,
        throughDay: calendarDateInTimezone(day.startsAt, own.timezone),
      }),
    }))
    .reverse()
    .slice(0, YOUR_DAYS_PAST_LIMIT);

  return { upcoming: upcoming.map((day) => ({ ...day, dayNumber: null })), past };
}

export type YourDayLinkOutcome = "sent" | "unavailable" | "failed";

export type YourDayLinkPlan =
  | {
      ok: true;
      kind: "upcoming" | "past";
      shopId: string;
      bookingId: string;
      personId: string;
      tripId: string;
      email: string;
      diverName: string;
      locale: DiverLocale;
      shopName: string;
      timezone: string;
      tripTitle: string;
      origin: string;
    }
  | { ok: false; reason: Exclude<YourDayLinkOutcome, "sent"> };

/** The target is only ever accepted from the list: same shop, person and rules, so a hand-made post opens nothing. `issueBookingCapability` hands back the one live delivered link. */
export async function openYourDay(
  db: AppDb,
  input: { shopId: string; fromBookingId: string; targetBookingId: string; now?: Date },
): Promise<string | null> {
  const days = await listYourDays(db, {
    shopId: input.shopId,
    bookingId: input.fromBookingId,
    now: input.now,
  });
  if (days.past.some((day) => day.bookingId === input.targetBookingId)) {
    const recapToken = await recapTokenFor(db, {
      shopId: input.shopId,
      bookingId: input.targetBookingId,
    });
    return recapToken ? `/recap/${recapToken}` : null;
  }
  if (!days.upcoming.some((day) => day.bookingId === input.targetBookingId)) return null;
  const issued = await issueBookingCapability(db, {
    shopId: input.shopId,
    bookingId: input.targetBookingId,
    purpose: "readiness",
    now: input.now,
    delivered: true,
  });
  return issued ? readinessLinkPath(issued.token) : null;
}

export function planLogEntryLink(
  db: AppDb,
  input: { shopId: string; day: { bookingId: string; title: string }; origin: string },
): Promise<YourDayLinkPlan> {
  return planForDay(db, input.shopId, input.day, "past", input.origin);
}

async function planForDay(
  db: AppDb,
  shopId: string,
  day: { bookingId: string; title: string },
  kind: "upcoming" | "past",
  givenOrigin?: string,
): Promise<YourDayLinkPlan> {
  const [context] = await db
    .select({
      personId: peopleWithRemoved.id,
      tripId: bookings.tripId,
      email: bookingAddress(peopleWithRemoved),
      diverName: peopleWithRemoved.fullName,
      personLocale: peopleWithRemoved.locale,
      shopName: shops.name,
      shopLocale: shops.defaultLocale,
      timezone: shops.timezone,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(and(eq(bookings.id, day.bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!context?.email) return { ok: false, reason: "unavailable" };
  const origin = givenOrigin ?? publicAppUrl();
  if (!origin) return { ok: false, reason: "failed" };

  return {
    ok: true,
    kind,
    shopId,
    bookingId: day.bookingId,
    personId: context.personId,
    tripId: context.tripId,
    email: context.email,
    diverName: context.diverName,
    locale: recipientLocale(context.personLocale, context.shopLocale),
    shopName: context.shopName,
    timezone: context.timezone,
    tripTitle: day.title,
    origin,
  };
}

/** Mailed every time: the asker cannot find it, and `issueBookingCapability` returns the same live URL. */
export async function sendYourDayLink(
  db: AppDb,
  plan: Extract<YourDayLinkPlan, { ok: true }>,
  now: Date = nowDate(),
): Promise<YourDayLinkOutcome> {
  const result = await withErasureCoordinatedBookingSend(
    db,
    {
      shopId: plan.shopId,
      bookingId: plan.bookingId,
      expectedPersonId: plan.personId,
      expectedTripId: plan.tripId,
      expectedEmail: plan.email,
    },
    async (tx) => {
      let url: string;
      let expiresAt: Date;
      if (plan.kind === "upcoming") {
        const issued = await issueBookingCapability(tx, {
          shopId: plan.shopId,
          bookingId: plan.bookingId,
          purpose: "readiness",
          expectedPersonId: plan.personId,
          expectedTripId: plan.tripId,
          now,
          delivered: true,
        });
        if (!issued) return null;
        url = readinessLinkPath(issued.token);
        expiresAt = issued.expiresAt;
      } else {
        const recapToken = await recapTokenFor(tx, plan);
        if (!recapToken) return null;
        url = `/recap/${recapToken}`;
        expiresAt = new Date(now.getTime() + RECAP_TOKEN_MAX_AGE_MS);
      }
      return sendAndRecordNotification(
        tx,
        {
          kind: "readiness_link",
          purpose: plan.kind === "upcoming" ? "other_day" : "log_entry",
          bookingId: plan.bookingId,
          shopId: plan.shopId,
          to: plan.email,
          locale: plan.locale,
          diverName: plan.diverName,
          shopName: plan.shopName,
          tripTitle: plan.tripTitle,
          readinessUrl: new URL(url, `${plan.origin}/`).toString(),
          expiresAt,
          timezone: plan.timezone,
        },
        { signal: notificationProviderSignal() },
      );
    },
  );
  if (!result) return "unavailable";
  return result.status === "sent" ? "sent" : "failed";
}

export async function latestDiveDayBooking(
  db: AppDb,
  input: { shopId: string; personId: string; now: Date },
): Promise<{ bookingId: string; title: string } | null> {
  const [row] = await db
    .select({ bookingId: bookings.id, title: trips.title })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.personId, input.personId),
        isNull(bookings.identityUnconfirmedAt),
        diveDay(trips),
        lte(trips.startsAt, input.now),
      ),
    )
    .orderBy(desc(trips.startsAt), asc(trips.title), desc(bookings.id))
    .limit(1);
  return row ?? null;
}
