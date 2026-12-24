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
import { bookingsLeftAtTheDock, bookingsWaitingOnAMissingPerson } from "./recap-dock.store";
import { unpauseRecapAutoSendAt } from "./recap-schedule";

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
 * Slack for missed runs; the once-per-booking `trip_recap` delivery row keeps an
 * overlapping window from double-sending (ADR 20260721-scheduled-reminder-cadence).
 */
const RECAP_LOOKBACK_HOURS = 48;

export type RecapRunSummary = {
  /** Active bookings on trips that departed inside the lookback window. */
  scanned: number;
  /** Recaps whose tracked channel reported a real send. */
  sent: number;
  skipped: number;
  /** Due but held for the shop's civil hours; apart from `skipped`, which means nothing to send. */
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
  /** Keyed by shop id; defaults to what the scanned shops have connected. */
  whatsAppProviders?: Map<string, CourtesyProvider>;
  appOrigin?: string | null;
};

type RecapScanScope = { shopId?: string; tripId?: string };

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

/** A staff send writes delivery records, which stop any later automatic send. */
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
 * Idempotent by the one-row-per-(booking, kind) delivery dedup. With no app
 * origin there is no link, so the run records `not_configured` instead of sending.
 */
export async function sendDueRecaps(
  db: AppDb,
  options: SendDueRecapsOptions,
): Promise<RecapRunSummary> {
  return sendRecaps(db, options);
}

/** The seats a run is about: in the send window, and on a diver who dived and may hear from us. */
async function recapRows(db: AppDb, scope: RecapScanScope, now: Date) {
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
        // A no-show never dived, so "here's what you dived" would be dishonest.
        ne(bookings.status, "no_show"),
        // A held seat waits for staff to confirm who took it: the
        // recap is about the matched diver record, sent to its address.
        isNull(bookings.identityUnconfirmedAt),
        eq(tripsWithDeleted.status, "scheduled"),
        // ADR 20261012-rehearsal-departures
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
  // Nobody marks a no-show for someone who turned up, so only the roll call
  // knows who was left at the dock.
  const ashore = await bookingsLeftAtTheDock(db, candidates);
  // And nobody on a boat with somebody "not back aboard" is told "welcome
  // back". Not recorded as skipped: the recap is still owed.
  const waiting = await bookingsWaitingOnAMissingPerson(db, candidates, now);
  return candidates.filter((row) => !ashore.has(row.booking.id) && !waiting.has(row.booking.id));
}

type RecapRow = Awaited<ReturnType<typeof recapRows>>[number];

/** Unsent, send-window-eligible seats, grouped by departure. */
function pendingRecapsByTrip(rows: RecapRow[], alreadySent: Set<string | null>, now: Date) {
  const pendingByTrip = new Map<string, [(typeof rows)[number], ...typeof rows]>();
  for (const row of rows) {
    if (alreadySent.has(row.booking.id) || !shopClock(row.shop, now).maySend("trip_recap"))
      continue;
    const group = pendingByTrip.get(row.trip.id);
    if (group) group.push(row);
    else pendingByTrip.set(row.trip.id, [row]);
  }
  return pendingByTrip;
}

async function recapFlySafeByBooking(
  db: AppDb,
  pendingByTrip: ReturnType<typeof pendingRecapsByTrip>,
  now: Date,
) {
  // Answered per diver, not per boat: "dived on an earlier day" is about a
  // person, so this email and `getRecapPageData` agree.
  const flySafeByBooking = new Map<string, FlySafeResult | null>();
  await queryBatches(
    db,
    [...pendingByTrip.values()].map((tripRows) => async () => {
      const [first] = tripRows;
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
  return flySafeByBooking;
}

type RecapEmail = {
  bookingId: string;
  shopId: string;
  shopName: string;
  phone: string | null;
  smsBody: string;
  locale: string;
  notification: Notification;
};

type RecapText = {
  /** The email was refused for good and this text stands in for it. */
  standsInForEmail?: boolean;
  bookingId: string;
  shopId: string;
  shopName: string;
  phone: string;
  smsBody: string;
  locale: string;
};

type RecapWords = {
  flySafeByBooking: Map<string, FlySafeResult | null>;
  highlightByTrip: Awaited<ReturnType<typeof recapHighlights>>;
};

/** Which channel each seat's recap goes by; a seat with none is counted or recorded here. */
async function composeRecaps(
  db: AppDb,
  rows: RecapRow[],
  run: RecapWords & { alreadySent: Set<string | null>; origin: string | null; now: Date },
  summary: RecapRunSummary,
) {
  const { alreadySent, origin, now, flySafeByBooking, highlightByTrip } = run;
  const emailWork: RecapEmail[] = [];
  const smsWork: RecapText[] = [];

  for (const { booking, person, trip, shop } of rows) {
    if (alreadySent.has(booking.id)) {
      summary.skipped += 1;
      continue;
    }
    // Held, not dropped: it stays due until a pass inside the shop's hours.
    if (!shopClock(shop, now).maySend("trip_recap")) {
      summary.held += 1;
      continue;
    }

    const recapUrl = origin
      ? new URL(recapLinkPath(booking.id, booking.recapLinkEpoch), `${origin}/`).toString()
      : null;
    const phone = smsRecipient(person.phone);
    // ADR 20260731-per-person-notification-locale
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
  return { emailWork, smsWork };
}

type RecapChannels = {
  email: NotificationProvider;
  sms: SmsProvider;
  whatsApp: Map<string, CourtesyProvider>;
};

/** Sends the emails, appending to `smsWork` the texts that stand in for a dead address. */
async function sendRecapEmails(
  db: AppDb,
  emailWork: RecapEmail[],
  smsWork: RecapText[],
  channels: RecapChannels,
  summary: RecapRunSummary,
) {
  const emailDeliveries = await sendNotificationBatch(
    db,
    emailWork.map((work) => work.notification),
    channels.email,
  );
  for (const [index, work] of emailWork.entries()) {
    const delivery = emailDeliveries[index] ?? { status: "failed" as const, retryable: true };
    await recordNotificationDelivery(db, {
      shopId: work.shopId,
      bookingId: work.bookingId,
      kind: "trip_recap",
      delivery,
    });
    // A dead address does not silence the phone: the text stands in, and its
    // `sent` row is what stops the next pass.
    if (delivery.status === "failed" && !delivery.retryable && work.phone) {
      smsWork.push({ ...work, phone: work.phone, standsInForEmail: true });
      continue;
    }
    // The courtesy text is a row of its own; texts switched off write nothing.
    if (delivery.status === "sent" && work.phone) {
      const courtesy = await sendCourtesyMessage(
        {
          to: work.phone,
          body: work.smsBody,
          locale: work.locale,
          shopName: work.shopName,
        },
        { sms: channels.sms, whatsapp: channels.whatsApp.get(work.shopId) ?? null },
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
}

async function sendRecapTexts(
  db: AppDb,
  smsWork: RecapText[],
  channels: RecapChannels,
  summary: RecapRunSummary,
) {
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
      { sms: channels.sms, whatsapp: channels.whatsApp.get(work.shopId) ?? null },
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
}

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
  const rows = await recapRows(db, scope, now);
  const summary: RecapRunSummary = {
    scanned: rows.length,
    sent: 0,
    skipped: 0,
    held: 0,
    failed: 0,
    optedOut: 0,
  };
  if (rows.length === 0) return summary;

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

  const pendingByTrip = pendingRecapsByTrip(rows, alreadySent, now);

  // A generated highlight is written to the trip before the first recap goes, so
  // every diver and the page read the same words; never over a crew's own.
  for (const [first] of pendingByTrip.values()) {
    const { trip, shop } = first;
    await autoFillRecapLine(db, trip, shop, options.marineLifeNamesIn);
  }
  // Read after the fill, so the email carries the line the page shows.
  const highlightByTrip = await recapHighlights(db, [...pendingByTrip.keys()]);

  const flySafeByBooking = await recapFlySafeByBooking(db, pendingByTrip, now);

  const { emailWork, smsWork } = await composeRecaps(
    db,
    rows,
    { alreadySent, origin, now, flySafeByBooking, highlightByTrip },
    summary,
  );
  const channels = { email: emailProvider, sms: smsProvider, whatsApp: whatsAppProviders };
  await sendRecapEmails(db, emailWork, smsWork, channels, summary);
  await sendRecapTexts(db, smsWork, channels, summary);

  return summary;
}
