import { and, eq, gt, inArray, isNotNull, isNull, lte, ne, or } from "drizzle-orm";
import { diveDaysBefore, listExecutedDives } from "@/db/after-the-dive/executed-dives";
import { bookingRecipient } from "@/db/bookings/booking-address";
import type { AppDb, DbExecutor } from "@/db/client";
import { issuePersonCourtesyEmailUnsubscribeToken } from "@/db/messages/courtesy-email";
import {
  notificationProviderForDb,
  recordNotificationDelivery,
  sendNotificationBatch,
} from "@/db/messages/notifications";
import { stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import { queryAll, queryBatches } from "@/db/platform/query-helpers";
import {
  bookings,
  includingDeleted,
  includingRemoved,
  notificationDeliveries,
  peopleWithRemoved,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { notRehearsal, seatNotCancelled } from "@/db/trips/trips";
import { tripsWithSomebodyMissing } from "@/features/boarding/roll-call-gaps";
import { shopClock } from "@/features/day/shop-clock";
import { recapLinkPath } from "@/lib/after-the-dive/recap-links";
import { isDiver } from "@/lib/bookings/participant-types";
import {
  type CourtesyProvider,
  type Notification,
  type NotificationProvider,
  publicAppUrl,
  recapText,
  recipientLocale,
  type SmsProvider,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
  smsRecipient,
} from "@/lib/messages/notifications";
import { DEFAULT_FLY_SAFE_HOURS, type FlySafeResult, flySafeFrom } from "@/lib/safety/fly-safe";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { rungOffsetMs } from "@/lib/trips/departure-clock";
import { autoFillRecapLine, type MarineLifeNamesIn, recapHighlights } from "./recap-assist.store";
import { unpauseRecapAutoSendAt } from "./recap-schedule";
import { bookingsLeftAtTheDock, bookingsWaitingOnAMissingPerson } from "./store";

/** A successful delivery freezes the close-out's shared recap content. */
export async function hasSentTripRecap(db: DbExecutor, shopId: string, tripId: string) {
  const rows = await db
    .select({
      bookingId: bookings.id,
      bookingStatus: bookings.status,
      deliveryStatus: notificationDeliveries.status,
    })
    .from(bookings)
    .leftJoin(
      notificationDeliveries,
      and(
        eq(notificationDeliveries.bookingId, bookings.id),
        eq(notificationDeliveries.shopId, shopId),
        eq(notificationDeliveries.kind, "trip_recap"),
      ),
    )
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        seatNotCancelled,
        ne(bookings.status, "no_show"),
        // Never sent one while held, so not owed one either.
        isNull(bookings.identityUnconfirmedAt),
      ),
    );
  // A diver left at the dock is never sent one, so counting them would hold
  // the departure at "not sent" forever.
  const ashore = await bookingsLeftAtTheDock(
    db,
    rows.map((row) => ({
      booking: { id: row.bookingId },
      shop: { id: shopId },
      trip: { id: tripId },
    })),
  );
  const owed = rows.filter((row) => !ashore.has(row.bookingId));
  return owed.length > 0 && owed.every((row) => row.deliveryStatus === "sent");
}

/** Set (or clear, with an empty string) a trip's crew-authored recap shout-out. */
export async function setTripRecapShoutout(
  db: AppDb,
  shopId: string,
  tripId: string,
  shoutout: string,
): Promise<boolean> {
  if (await hasSentTripRecap(db, shopId, tripId)) return false;
  const [trip] = await db
    .update(tripsWithDeleted)
    .set({ recapShoutout: shoutout.trim() || null })
    .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)))
    .returning({ id: tripsWithDeleted.id });
  return Boolean(trip);
}

/**
 * How far back a run looks for departed trips. The hourly recap scan catches a
 * trip on its first run after the four-hour floor; 48h leaves a full missed-run
 * of slack, and the once-per-booking `trip_recap` delivery row means an
 * overlapping window never double-sends (docs ADR 20260721-scheduled-reminder-cadence).
 */
const RECAP_LOOKBACK_HOURS = 48;

export type RecapRunSummary = {
  /** Active bookings on trips that departed inside the lookback window. */
  scanned: number;
  /** Recaps whose tracked channel reported a real send. */
  sent: number;
  /** Bookings whose recap was already delivered. */
  skipped: number;
  /**
   * Recaps that were due and were held for the shop's civil hours
   * (`src/lib/messages/send-window.ts`) — a four-hour delay after a night dive lands at
   * 3 AM. Counted apart from `skipped`: that one means "nothing to send", this
   * one means "something, waiting for morning".
   */
  held: number;
  /** Recaps whose tracked channel failed or was not configured. */
  failed: number;
  /** Divers who self-served out of courtesy email (`people.courtesyEmailOptOutAt`). */
  optedOut: number;
};

export type SendDueRecapsOptions = {
  /** The species names for the highlight line, worded by the caller (`marineLifeNamesIn` in `src/i18n`). */
  marineLifeNamesIn: MarineLifeNamesIn;
  now?: Date;
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  /**
   * Per-shop WhatsApp senders, keyed by shop id; defaults to whatever the
   * scanned shops have connected (docs ADR 20260802-whatsapp-cloud-api-per-shop).
   */
  whatsAppProviders?: Map<string, CourtesyProvider>;
  /** Origin for the recap link; defaults to the configured public app URL. */
  appOrigin?: string | null;
};

type RecapScanScope = { shopId?: string; tripId?: string };

/**
 * Pause automatic recap sending for a trip.
 */
export async function pauseTripRecapAutoSend(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<boolean> {
  const result = await db
    .update(tripsWithDeleted)
    .set({ recapAutoSendPaused: true })
    .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)));
  return (result.rowCount ?? 0) > 0;
}

/**
 * Unpause automatic recap sending for a trip.
 * Sets the new auto-send time to the later of (the original sending time, 1 hour after the unpause).
 */
export async function unpauseTripRecapAutoSend(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  unpausedAt: Date = nowDate(),
): Promise<{ ok: boolean; autoSendAt: Date | null }> {
  const [trip] = await db
    .select({ id: trips.id, endsAt: trips.endsAt, status: trips.status })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);

  if (trip?.status !== "scheduled") {
    return { ok: false, autoSendAt: null };
  }

  const nextAutoSendAt = unpauseRecapAutoSendAt(trip.endsAt, unpausedAt);
  await db
    .update(tripsWithDeleted)
    .set({ recapAutoSendPaused: false, recapAutoSendAt: nextAutoSendAt })
    .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)));

  return { ok: true, autoSendAt: nextAutoSendAt };
}

/**
 * A staff-triggered send can be initiated whenever staff wants on an ended departure.
 * Sending recaps creates delivery records, naturally stopping any future automatic send.
 */
export type SendTripRecapsResult =
  | { ok: true; summary: RecapRunSummary }
  | { ok: false; reason: "not_found" }
  /** Somebody on the departure is "not back aboard": nothing was sent. */
  | { ok: false; reason: "held" };

export async function sendTripRecaps(
  db: AppDb,
  input: { shopId: string; tripId: string; options: SendDueRecapsOptions },
): Promise<SendTripRecapsResult> {
  const now = input.options.now ?? nowDate();
  const [trip] = await db
    .select({ id: trips.id, endsAt: trips.endsAt, status: trips.status })
    .from(trips)
    .where(and(eq(trips.id, input.tripId), eq(trips.shopId, input.shopId)))
    .limit(1);
  if (trip?.status !== "scheduled") return { ok: false, reason: "not_found" };
  if ((await tripsWithSomebodyMissing(db, input.shopId, [input.tripId], now)).size > 0) {
    return { ok: false, reason: "held" };
  }
  return {
    ok: true,
    summary: await sendRecaps(
      db,
      { ...input.options, now },
      { shopId: input.shopId, tripId: input.tripId },
    ),
  };
}

/**
 * Send the post-trip recap for every booking on a trip that departed within the
 * lookback window and hasn't been sent one yet. Idempotent by the same
 * one-row-per-(booking, kind) delivery dedup as the pre-trip reminders. The
 * recap link is the whole point, so a run with no resolvable app origin records
 * `not_configured` (surfaced on the staff dashboard) rather than sending a
 * dead-end email. Email is the tracked channel; a textable phone gets a
 * courtesy text on top — over the shop's own WhatsApp when it has connected
 * one, over platform SMS otherwise (`src/lib/messages/notifications/courtesy.ts`).
 */
export async function sendDueRecaps(
  db: AppDb,
  options: SendDueRecapsOptions,
): Promise<RecapRunSummary> {
  return sendRecaps(db, options);
}

/** Shared dispatcher for the all-shop cron and a single eligible departure. */
async function sendRecaps(
  db: AppDb,
  options: SendDueRecapsOptions,
  scope: RecapScanScope = {},
): Promise<RecapRunSummary> {
  const now = options.now ?? nowDate();
  const emailProvider = notificationProviderForDb(options.emailProvider);
  const smsProvider = stopListedSmsProvider(
    db,
    options.smsProvider ?? smsProviderFromEnvironment(),
  );
  const origin = options.appOrigin === undefined ? publicAppUrl() : options.appOrigin;
  const since = new Date(now.getTime() - RECAP_LOOKBACK_HOURS * HOUR_MS);
  const eligibleBefore = new Date(now.getTime() - rungOffsetMs("recap_due"));

  const candidates = await db
    .select({
      booking: bookings,
      person: bookingRecipient(peopleWithRemoved),
      trip: tripsWithDeleted,
      shop: shops,
    })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(
      and(
        seatNotCancelled,
        // A no-show never dived — sending "here's what you dived" (and the
        // tip/review asks that ride the same page) would be dishonest
        // (Codex finding).
        ne(bookings.status, "no_show"),
        // A held seat waits for staff to confirm who took it: the
        // recap is about the matched diver record, sent to its address.
        isNull(bookings.identityUnconfirmedAt),
        eq(tripsWithDeleted.status, "scheduled"),
        // A rehearsal's test divers get no recap, by any channel (ADR
        // 20261012-rehearsal-departures).
        notRehearsal(tripsWithDeleted),
        ...(scope.shopId ? [eq(tripsWithDeleted.shopId, scope.shopId)] : []),
        ...(scope.tripId
          ? [eq(tripsWithDeleted.id, scope.tripId)]
          : [
              eq(tripsWithDeleted.recapAutoSendPaused, false),
              isNotNull(tripsWithDeleted.endsAt),
              // A recap a staffer released late (`unpauseTripRecapAutoSend`) —
              // a hold on a missing diver can outlast the lookback —
              // is in the window by its rescheduled time, not lost to it.
              or(gt(tripsWithDeleted.endsAt, since), gt(tripsWithDeleted.recapAutoSendAt, since)),
              or(
                and(
                  isNotNull(tripsWithDeleted.recapAutoSendAt),
                  lte(tripsWithDeleted.recapAutoSendAt, now),
                ),
                and(
                  isNull(tripsWithDeleted.recapAutoSendAt),
                  lte(tripsWithDeleted.endsAt, eligibleBefore),
                ),
              ),
            ]),
      ),
    );
  // A diver the crew left at the dock never dived, for the same reason a
  // no-show never did — but nobody marks a no-show for someone who turned up,
  // so the roll call is the only place that fact is written.
  const ashore = await bookingsLeftAtTheDock(db, candidates);
  // And nobody on a boat with somebody "not back aboard" is told "welcome
  // back". Not recorded as skipped: the recap is still owed.
  const waiting = await bookingsWaitingOnAMissingPerson(db, candidates, now);
  const rows = candidates.filter(
    (row) => !ashore.has(row.booking.id) && !waiting.has(row.booking.id),
  );
  const summary: RecapRunSummary = {
    scanned: rows.length,
    sent: 0,
    skipped: 0,
    held: 0,
    failed: 0,
    optedOut: 0,
  };
  if (rows.length === 0) return summary;

  // One query for the whole scan rather than a lookup per booking.
  const whatsAppProviders =
    options.whatsAppProviders ??
    (await whatsAppProvidersForShops(
      db,
      rows.map((row) => row.shop.id),
    ));

  const bookingIds = rows.map((r) => r.booking.id);
  const delivered = await db
    .select({ bookingId: notificationDeliveries.bookingId })
    .from(notificationDeliveries)
    .where(
      and(
        inArray(notificationDeliveries.bookingId, bookingIds),
        eq(notificationDeliveries.kind, "trip_recap"),
        eq(notificationDeliveries.status, "sent"),
      ),
    );
  const alreadySent = new Set(delivered.map((d) => d.bookingId));

  // Group unsent, send-window-eligible work once. Delivered and held rows
  // still reach the outcome loop below, preserving scanned/skipped/held counts.
  const pendingByTrip = new Map<string, typeof rows>();
  for (const row of rows) {
    if (alreadySent.has(row.booking.id) || !shopClock(row.shop, now).maySend("trip_recap"))
      continue;
    const group = pendingByTrip.get(row.trip.id);
    if (group) group.push(row);
    else pendingByTrip.set(row.trip.id, [row]);
  }

  // **The highlight a crew left blank**, for a shop that switched on "Recap
  // highlights": Claude's line from the logged sightings, written to the trip
  // before the first recap of it goes, so every diver on the boat and the page
  // read the same words. Never over a crew's own; dark or refused, the recap
  // goes without one exactly as before (`src/features/after-the-dive/recap/recap-assist.store.ts`).
  for (const [first] of pendingByTrip.values()) {
    const { trip, shop } = first;
    await autoFillRecapLine(db, trip, shop, options.marineLifeNamesIn);
  }
  // Read after the fill, so the email carries the line the page shows.
  const highlightByTrip = await recapHighlights(db, [...pendingByTrip.keys()]);

  // When each diver may fly (`src/lib/safety/fly-safe.ts`), from the same
  // `executed_dives` the after-state reads. Read once per departure, answered
  // per diver: "dived on an earlier day" is a fact about a person, so this
  // email and `getRecapPageData` agree about one diver, not about a whole boat.
  const flySafeByBooking = new Map<string, FlySafeResult | null>();
  await queryBatches(
    db,
    [...pendingByTrip.values()].map((tripRows) => async () => {
      const first = tripRows[0];
      const tripId = first.trip.id;
      const shopId = first.shop.id;
      const [lived, divedRecentlyIds] = await queryAll(db, [
        () => listExecutedDives(db, shopId, tripId),
        () =>
          diveDaysBefore(
            db,
            shopId,
            tripRows.map((r) => r.booking.personId),
            first.trip.startsAt,
            first.shop.timezone,
          ),
      ]);
      const executed = lived.map(({ executed: dive }) => ({
        diveNumber: dive.diveNumber,
        exitedAt: dive.exitedAt,
      }));
      for (const r of tripRows) {
        flySafeByBooking.set(
          r.booking.id,
          // Same silence as the page for a rider or a snorkeler.
          isDiver(r.booking.participantType)
            ? flySafeFrom({
                executedDives: executed,
                plannedDives: first.trip.plannedDives,
                endsAt: first.trip.endsAt,
                divedRecently: divedRecentlyIds.dived.has(r.booking.personId),
                exceedsNoDecoLimits: first.trip.exceedsNoDecoLimits,
                decompressionRecently: divedRecentlyIds.decompression.has(r.booking.personId),
                now,
                hours: DEFAULT_FLY_SAFE_HOURS,
              })
            : null,
        );
      }
    }),
  );

  const emailWork: Array<{
    bookingId: string;
    shopId: string;
    shopName: string;
    phone: string | null;
    smsBody: string;
    locale: string;
    notification: Notification;
  }> = [];
  const smsWork: Array<{
    /** The email was refused for good and this text stands in for it. */
    standsInForEmail?: boolean;
    bookingId: string;
    shopId: string;
    shopName: string;
    phone: string;
    smsBody: string;
    locale: string;
  }> = [];

  for (const { booking, person, trip, shop } of rows) {
    if (alreadySent.has(booking.id)) {
      summary.skipped += 1;
      continue;
    }
    // A recap four hours after a night dive would land at 3 AM: held, not
    // dropped, because it stays due until a pass inside the shop's hours.
    if (!shopClock(shop, now).maySend("trip_recap")) {
      summary.held += 1;
      continue;
    }

    const recapUrl = origin
      ? new URL(recapLinkPath(booking.id, booking.recapLinkEpoch), `${origin}/`).toString()
      : null;
    const phone = smsRecipient(person.phone);
    // The diver's recorded locale, then the shop's (ADR 20260731-per-person-notification-locale).
    const locale = recipientLocale(person.locale, shop.defaultLocale);
    const smsBody = recapUrl ? recapText(locale, { shopName: shop.name, recapUrl }) : "";

    if (recapUrl && person.email && !person.courtesyEmailOptOutAt) {
      const unsubscribeToken = await issuePersonCourtesyEmailUnsubscribeToken(db, {
        shopId: shop.id,
        personId: person.id,
      });
      emailWork.push({
        bookingId: booking.id,
        shopId: shop.id,
        shopName: shop.name,
        phone,
        smsBody,
        locale,
        notification: {
          kind: "trip_recap",
          bookingId: booking.id,
          shopId: shop.id,
          to: person.email,
          locale,
          shopName: shop.name,
          tripTitle: trip.title,
          startsAt: trip.startsAt,
          timezone: shop.timezone,
          flySafe: flySafeByBooking.get(booking.id) ?? undefined,
          recapUrl,
          unsubscribeUrl: new URL(`/unsubscribe/${unsubscribeToken}`, `${origin}/`).toString(),
          diverName: person.fullName,
          highlight: highlightByTrip.get(trip.id) ?? undefined,
        },
      });
    } else if (recapUrl && phone) {
      smsWork.push({
        bookingId: booking.id,
        shopId: shop.id,
        shopName: shop.name,
        phone,
        smsBody,
        locale,
      });
    } else if (recapUrl && person.email && person.courtesyEmailOptOutAt) {
      // Opted out of courtesy email and no phone to fall back to — not a
      // delivery problem, so no `not_configured` row; just don't send.
      summary.optedOut += 1;
    } else {
      // No app origin (no link to send) or no reachable channel — record the gap.
      await recordNotificationDelivery(db, {
        shopId: shop.id,
        bookingId: booking.id,
        kind: "trip_recap",
        delivery: { status: "not_configured" },
      });
      summary.failed += 1;
    }
  }

  const emailDeliveries = await sendNotificationBatch(
    db,
    emailWork.map((work) => work.notification),
    emailProvider,
  );
  for (let index = 0; index < emailWork.length; index += 1) {
    const work = emailWork[index];
    const delivery = emailDeliveries[index] ?? { status: "failed" as const, retryable: true };
    await recordNotificationDelivery(db, {
      shopId: work.shopId,
      bookingId: work.bookingId,
      kind: "trip_recap",
      delivery,
    });
    // A dead address does not silence the phone (notifications-03): the text
    // stands in, and its `sent` row is what stops the next pass.
    if (delivery.status === "failed" && !delivery.retryable && work.phone) {
      smsWork.push({ ...work, phone: work.phone, standsInForEmail: true });
      continue;
    }
    // The courtesy text beside a sent email is a row of its own, on its own
    // channel (notifications-14); texts switched off write nothing.
    if (delivery.status === "sent" && work.phone) {
      const courtesy = await sendCourtesyMessage(
        {
          to: work.phone,
          body: work.smsBody,
          locale: work.locale,
          shopName: work.shopName,
        },
        { sms: smsProvider, whatsapp: whatsAppProviders.get(work.shopId) ?? null },
      );
      if (courtesy.delivery.status !== "not_configured")
        await recordNotificationDelivery(db, {
          shopId: work.shopId,
          bookingId: work.bookingId,
          kind: "trip_recap",
          channel: courtesy.channel,
          delivery: courtesy.delivery,
        });
    }
    if (delivery.status === "sent") summary.sent += 1;
    else summary.failed += 1;
  }

  for (const work of smsWork) {
    // Phone-only diver: the courtesy text is the tracked channel, whichever of
    // WhatsApp or SMS carried it.
    const { delivery, channel } = await sendCourtesyMessage(
      {
        to: work.phone,
        body: work.smsBody,
        locale: work.locale,
        shopName: work.shopName,
      },
      { sms: smsProvider, whatsapp: whatsAppProviders.get(work.shopId) ?? null },
    );
    // A stand-in that could not go leaves the email's refused row as the record.
    if (work.standsInForEmail && delivery.status === "not_configured") {
      summary.failed += 1;
      continue;
    }
    await recordNotificationDelivery(db, {
      shopId: work.shopId,
      bookingId: work.bookingId,
      kind: "trip_recap",
      channel,
      delivery,
    });
    if (delivery.status === "sent") summary.sent += 1;
    else summary.failed += 1;
  }

  return summary;
}
