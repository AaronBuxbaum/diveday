// file-length-ok: over the limit when the rule was set
import { and, eq, getViewSelectedFields, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { withErasureCoordinatedBookingSend } from "@/db/boarding/erasure-coordinated-send";
import { bookingAddress, bookingRecipient } from "@/db/bookings/booking-address";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { heldQueuedOfKind, heldSendValues } from "@/db/messages/held-send-rows";
import {
  notificationProviderForDb,
  recordNotificationDelivery,
  sendAndRecordNotification,
} from "@/db/messages/notifications";
import { isSmsOptedOut, stopListedSmsProvider } from "@/db/messages/sms-opt-outs";
import { whatsAppProvidersForShops } from "@/db/messages/whatsapp-accounts";
import {
  bookings,
  includingDeleted,
  notificationSendQueue,
  people,
  peopleWithRemoved,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { seatIsHeld } from "@/lib/boarding/no-show";
import { readinessLinkPath } from "@/lib/bookings/booking-capabilities";
import {
  heldSendPayloadSchema,
  heldSendRunAt,
  mergeRescheduleHolds,
  type TripRescheduledPayload,
} from "@/lib/messages/held-sends";
import {
  type CourtesyProvider,
  type NotificationDelivery,
  type NotificationProvider,
  notificationProviderSignal,
  notificationTripTitle,
  publicAppUrl,
  recipientLocale,
  rescheduledText,
  type SmsProvider,
  sendCourtesyMessage,
  smsProviderFromEnvironment,
  smsRecipient,
} from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { meetingPointForMessage, meetingPointOfRows } from "@/lib/trips/meeting-point";
import { lastDayStartsAt } from "./departure-notes";
import { lockTripRevisionNotificationFence } from "./trip-revision-notification-fence";
import { notRehearsal } from "./trips-live";
import { seatHeld } from "./trips-queries";

/**
 * **Telling the booked divers a departure moved** (glossary "Reschedule notice").
 *
 * Moving a departure, on the board or on the trip page, bumped
 * `trips.revision` so every subscribed calendar re-alerted, and told no booked
 * diver: the person most likely to stand at the dock at the old time was the
 * one person nothing reached. Now the move holds one send (a held send, kind
 * `trip_rescheduled`, the same eight seconds and Undo every staff send takes),
 * and when it leaves, every booked seat hears the new time by its usual
 * channel.
 *
 * **Who is addressed, and who is not.** One message per seat that is still on
 * the boat (`booked`, checked in or not), to the email or phone on *that seat's
 * own person record* — never the booker's, never a party lead's, never an
 * address the hold carried (it carries ids only). A seat whose identity is
 * still held is skipped: the address on that record may be somebody
 * else's, the same rule the reminders keep. A cancelled seat, a no-show, and
 * a deleted person are not on the list at all.
 */

export type RescheduleNoticeOutcome = {
  /** Seats the notice reached on its tracked channel. */
  told: number;
  /** Seats whose tracked channel failed or had nowhere to go. */
  failed: number;
  /** Seats waiting for staff to confirm who the diver is. */
  identityHeld: number;
};

/** How many seats a notice for this departure would address right now. */
async function rescheduleAudienceCount(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<number> {
  const rows = await db
    .select({ id: bookings.id })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, shopId)))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        seatHeld,
        isNull(bookings.identityUnconfirmedAt),
      ),
    );
  return rows.length;
}

export type HeldRescheduleNotice = { id: string; runAt: Date; told: number };

/**
 * Whether a held notice is about the meeting point alone: the time it
 * would tell the divers they had is the time the departure still has. The
 * staff row says "the new meeting point" for it rather than "the new time".
 */
export async function heldRescheduleIsPlaceOnly(
  db: AppDb,
  shopId: string,
  payload: TripRescheduledPayload,
): Promise<boolean> {
  if (!payload.meetingPointMoved) return false;
  const [trip] = await db
    .select({ startsAt: trips.startsAt })
    .from(trips)
    .where(and(eq(trips.id, payload.tripId), eq(trips.shopId, shopId)))
    .limit(1);
  return trip?.startsAt.getTime() === Date.parse(payload.previousStartsAt);
}

/**
 * Whether the departure is still ahead of the divers: its last day has not
 * started. A multi-day course is reachable between its days, so a meeting
 * point moved after day one still reaches its students (as departure notes
 * do, H-20261025-departure-note-limits).
 */
async function stillAhead(
  db: DbExecutor,
  trip: { id: string; shopId: string; startsAt: Date },
  now: Date,
): Promise<boolean> {
  const lastDay = await lastDayStartsAt(db, { shopId: trip.shopId, tripId: trip.id });
  const sails = lastDay && lastDay > trip.startsAt ? lastDay : trip.startsAt;
  return sails.getTime() > now.getTime();
}

/** The divers know the current time again: nothing is owed them. */
async function clearDiversTold(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  expectedRevision?: number,
) {
  await db
    .update(tripsWithDeleted)
    .set({ diversToldStartsAt: null, diversToldMeetingPoint: false })
    .where(
      and(
        eq(tripsWithDeleted.id, tripId),
        eq(tripsWithDeleted.shopId, shopId),
        ...(expectedRevision === undefined
          ? []
          : [eq(tripsWithDeleted.revision, expectedRevision)]),
      ),
    );
}

/**
 * Hold the notice for a move. Null, and nothing held, when there is nobody to
 * tell or nothing to say: no booked seat, a departure that is not live and
 * scheduled, or a departure back where the divers were last told it was. A
 * second move inside the hold replaces the first hold
 * (`mergeRescheduleHolds`), so a staffer who drags a departure twice sends one
 * message with the time the divers actually had.
 *
 * **The "before" time is the server's own** (`trips.divers_told_starts_at`).
 * A move passes `movedFrom`, the start its own transaction replaced, and it is
 * recorded only when nothing older is: a second move before anybody was told
 * keeps the first. "Tell them" after an Undo passes nothing and reads the
 * recorded time back, so no form can put words like "It was 6am" into a
 * diver's inbox; with no record of a move, there is nothing to hold.
 */
// length-ok: over the limit when the rule was set
export async function holdRescheduleNotice(
  db: AppDb,
  input: {
    shopId: string;
    tripId: string;
    /** The start a server-side move just replaced. Absent for "Tell them". */
    movedFrom?: Date;
    /**
     * Whether this move moved the meeting point. Absent for "Tell them", which
     * reads what was recorded (`trips.divers_told_meeting_point`) and never a
     * form.
     */
    meetingPointMoved?: boolean;
    actorPersonId: string | null;
    now?: Date;
  },
): Promise<HeldRescheduleNotice | null> {
  const now = input.now ?? nowDate();
  return db.transaction(async (tx) => {
    // Serialize every hold merge/replacement before reading trip state. This
    // shares the revision writer's lock order and prevents staff edits and a
    // stale-dispatch recovery from each inserting a hold based on the other's
    // pre-commit snapshot.
    await lockTripRevisionNotificationFence(tx, input.shopId, input.tripId, "revision-write");
    const [trip] = await tx
      .select({
        id: tripsWithDeleted.id,
        startsAt: tripsWithDeleted.startsAt,
        status: tripsWithDeleted.status,
        diversToldStartsAt: tripsWithDeleted.diversToldStartsAt,
        diversToldMeetingPoint: tripsWithDeleted.diversToldMeetingPoint,
      })
      .from(tripsWithDeleted)
      // A rehearsal tells nobody anything (ADR 20261012-rehearsal-departures):
      // its moves hold no notice, so "Tell them" has nothing to send.
      .where(
        and(
          eq(tripsWithDeleted.id, input.tripId),
          eq(tripsWithDeleted.shopId, input.shopId),
          isNull(tripsWithDeleted.deletedAt),
          notRehearsal(tripsWithDeleted),
        ),
      )
      .limit(1)
      .for("update");
    if (trip?.status !== "scheduled") return null;
    // A departure that has sailed hears nothing, so the staffer is told nothing
    // is on its way rather than "Telling 11 divers".
    if (!(await stillAhead(tx, { ...trip, shopId: input.shopId }, now))) return null;
    const toldStartsAt = trip.diversToldStartsAt ?? input.movedFrom ?? null;
    // The place has moved if an earlier move said so or this one does.
    const placeMoved = trip.diversToldMeetingPoint || (input.meetingPointMoved ?? false);

    const pendingRows = await tx
      .select({ id: notificationSendQueue.id, payload: notificationSendQueue.intent })
      .from(notificationSendQueue)
      .where(heldQueuedOfKind(input.shopId, "trip_rescheduled"));
    const pending: { id: string; payload: TripRescheduledPayload }[] = [];
    for (const row of pendingRows) {
      const parsed = heldSendPayloadSchema.safeParse(row.payload);
      if (parsed.success && parsed.data.kind === "trip_rescheduled") {
        if (parsed.data.tripId === input.tripId) pending.push({ id: row.id, payload: parsed.data });
      }
    }
    const merged = toldStartsAt
      ? mergeRescheduleHolds(
          pending.map((heldSend) => heldSend.payload),
          {
            kind: "trip_rescheduled",
            tripId: input.tripId,
            previousStartsAt: toldStartsAt.toISOString(),
            meetingPointMoved: placeMoved,
          },
          trip.startsAt,
        )
      : null;
    // The earlier holds are folded into this one, or there is nothing left to
    // say; either way they must not leave on their own.
    if (pending.length > 0) {
      // Still queued in the delete: a hold a client released meanwhile is
      // already sending, and folding it would only lose the merge's record.
      await tx.delete(notificationSendQueue).where(
        and(
          heldQueuedOfKind(input.shopId, "trip_rescheduled"),
          inArray(
            notificationSendQueue.id,
            pending.map((heldSend) => heldSend.id),
          ),
        ),
      );
    }
    // Back where the divers were told (or never moved): they know the time.
    const hasRecord = Boolean(trip.diversToldStartsAt) || trip.diversToldMeetingPoint;
    if (!merged) {
      if (hasRecord) await clearDiversTold(tx, input.shopId, input.tripId);
      return null;
    }

    // Identity-held seats are not in the send audience, but they still owe
    // this move once staff settle who the diver is. Record that obligation
    // under the same revision fence, while holding the trip row before any
    // booking rows. This keeps move/cancel writers on the established
    // trip-before-booking order and stores no contact data.
    if (toldStartsAt) {
      const heldSeats = await lockSeatRows(
        tx
          .select({ id: bookings.id })
          .from(bookings)
          .innerJoin(
            peopleWithRemoved,
            and(
              eq(peopleWithRemoved.id, bookings.personId),
              eq(peopleWithRemoved.shopId, input.shopId),
            ),
          )
          .where(
            and(
              eq(bookings.shopId, input.shopId),
              eq(bookings.tripId, input.tripId),
              seatHeld,
              isNotNull(bookings.identityUnconfirmedAt),
              isNull(peopleWithRemoved.deletedAt),
            ),
          ),
        { of: bookings },
      );
      if (heldSeats.length > 0) {
        await tx
          .update(bookings)
          .set({
            rescheduleMissedFrom: sql`coalesce(${bookings.rescheduleMissedFrom}, ${toldStartsAt.toISOString()}::timestamptz)`,
            rescheduleMissedPlace: merged.meetingPointMoved
              ? true
              : sql`${bookings.rescheduleMissedPlace}`,
          })
          .where(
            and(
              eq(bookings.shopId, input.shopId),
              eq(bookings.tripId, input.tripId),
              inArray(
                bookings.id,
                heldSeats.map((seat) => seat.id),
              ),
              seatHeld,
              isNotNull(bookings.identityUnconfirmedAt),
            ),
          );
      }
    }

    const told = await rescheduleAudienceCount(tx, input.shopId, input.tripId);
    // Nobody on the boat holds the old time; whoever books next sees the new one.
    if (told === 0) {
      if (hasRecord) await clearDiversTold(tx, input.shopId, input.tripId);
      return null;
    }
    if (
      trip.diversToldStartsAt?.getTime() !== toldStartsAt?.getTime() ||
      trip.diversToldMeetingPoint !== merged.meetingPointMoved
    ) {
      await tx
        .update(tripsWithDeleted)
        .set({ diversToldStartsAt: toldStartsAt, diversToldMeetingPoint: merged.meetingPointMoved })
        .where(
          and(eq(tripsWithDeleted.id, input.tripId), eq(tripsWithDeleted.shopId, input.shopId)),
        );
    }
    // Equivalent to holdSend, performed on this transaction executor so the
    // pending-row replacement and new hold commit atomically under the fence.
    const payload = heldSendPayloadSchema.parse(merged);
    const runAt = heldSendRunAt(payload, now);
    const [held] = await tx
      .insert(notificationSendQueue)
      .values(
        heldSendValues({
          shopId: input.shopId,
          payload,
          actorPersonId: input.actorPersonId,
          runAt,
        }),
      )
      .returning({ id: notificationSendQueue.id });
    if (!held) throw new Error("held send was not written");
    return { id: held.id, runAt, told };
  });
}

export type SendRescheduleNoticesOptions = {
  now?: Date;
  emailProvider?: NotificationProvider;
  smsProvider?: SmsProvider;
  whatsAppProviders?: Map<string, CourtesyProvider>;
  /** Origin for readiness links; defaults to the configured public app URL. */
  appOrigin?: string | null;
};

/** The held send itself: one message per booked seat, by its usual channel. */
export async function sendRescheduleNotices(
  db: AppDb,
  shopId: string,
  payload: TripRescheduledPayload,
  options: SendRescheduleNoticesOptions = {},
): Promise<RescheduleNoticeOutcome> {
  const outcome: RescheduleNoticeOutcome = { told: 0, failed: 0, identityHeld: 0 };
  let staleSnapshot = false;
  const now = options.now ?? nowDate();
  const [row] = await db
    .select({ trip: getViewSelectedFields(trips), shop: shops })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    // The text path below goes straight to the courtesy primitive, so the
    // rehearsal guard sits on this read rather than at the email chokepoint.
    .where(and(eq(trips.id, payload.tripId), eq(trips.shopId, shopId), notRehearsal(trips)))
    .limit(1);
  if (row?.trip.status !== "scheduled") return outcome;
  const { trip, shop } = row;
  const previousStartsAt = new Date(payload.previousStartsAt);
  const timeMoved = previousStartsAt.getTime() !== trip.startsAt.getTime();
  // Moved and moved back before the cron swept a closed tab's hold. A save
  // that moved only the meeting point still has that to say.
  if (!timeMoved && !payload.meetingPointMoved) return outcome;
  // Nothing to tell about a departure that has already left: for a
  // multi-day course, once its last day has.
  if (!(await stillAhead(db, trip, now))) return outcome;

  const seats = await db
    .select({ booking: bookings, person: bookingRecipient(people) })
    .from(bookings)
    // The seat's own person, and only within this shop: the one record whose
    // address this message may use.
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, shopId)))
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, trip.id), seatHeld));
  if (seats.length === 0) return outcome;

  const meetingPoint = payload.meetingPointMoved
    ? meetingPointForMessage(meetingPointOfRows(shop, trip))
    : undefined;
  const channels = await seatChannels(db, shop.id, options);
  // Each seat's current STOP state is re-read inside its erasure send fence.
  for (const { booking, person } of seats) {
    const told = await tellSeat(db, {
      shop,
      trip,
      booking,
      person,
      previousStartsAt,
      meetingPoint,
      channels,
      now,
    });
    if (told === "stale") staleSnapshot = true;
    if (told === "identity-held") outcome.identityHeld += 1;
    else if (told !== "skipped" && told !== "stale") outcome[told] += 1;
  }
  // Claiming a held row deletes it. If a trip or inherited shop edit won the
  // fence before this dispatch, restore a fresh hold from the authoritative
  // trip state so the obsolete snapshot is suppressed without losing the
  // notice entirely. The original payload is server-created and contains the
  // last start the divers knew.
  if (staleSnapshot) {
    await holdRescheduleNotice(db, {
      shopId: shop.id,
      tripId: trip.id,
      movedFrom: previousStartsAt,
      meetingPointMoved: payload.meetingPointMoved,
      actorPersonId: null,
      now,
    });
  }
  // The divers have the new time now; a later move starts from this one.
  if (outcome.told > 0 && !staleSnapshot) {
    await clearDiversTold(db, shop.id, trip.id, trip.revision);
  }
  return outcome;
}

type SeatChannels = {
  emailProvider: NotificationProvider;
  smsProvider: SmsProvider;
  whatsApp: CourtesyProvider | null;
  origin: string | null;
};

async function seatChannels(
  db: AppDb,
  shopId: string,
  options: SendRescheduleNoticesOptions,
): Promise<SeatChannels> {
  return {
    emailProvider: notificationProviderForDb(options.emailProvider),
    smsProvider: stopListedSmsProvider(db, options.smsProvider ?? smsProviderFromEnvironment()),
    whatsApp:
      (options.whatsAppProviders ?? (await whatsAppProvidersForShops(db, [shopId]))).get(shopId) ??
      null,
    origin: options.appOrigin === undefined ? publicAppUrl() : options.appOrigin,
  };
}

/**
 * Tell one seat its new time, by its usual channel: the email on the seat's own
 * person record with the courtesy text riding a delivered email, or the
 * courtesy text alone when there is no email. `seatMovedAt` marks a seat that
 * moved to another departure rather than a departure that moved. `capability`
 * is the seat's readiness link when the caller minted it ahead (a whole
 * departure's, in one insert); left out, one is minted here.
 */
async function tellSeat(
  db: AppDb,
  input: {
    shop: typeof shops.$inferSelect;
    trip: typeof tripsWithDeleted.$inferSelect;
    booking: typeof bookings.$inferSelect;
    person: typeof peopleWithRemoved.$inferSelect;
    previousStartsAt: Date;
    meetingPoint: ReturnType<typeof meetingPointForMessage> | undefined;
    channels: SeatChannels;
    now: Date;
    seatMovedAt?: Date;
  },
): Promise<"told" | "failed" | "identity-held" | "skipped" | "stale"> {
  const { shop, trip, booking, person } = input;
  const result = await withErasureCoordinatedBookingSend(
    db,
    {
      shopId: shop.id,
      bookingId: booking.id,
      expectedPersonId: person.id,
      expectedTripId: trip.id,
      expectedEmail: person.email,
      expectedPhone: person.phone,
      // Match retry dispatch lock order: shop material, trip revision, then
      // erasure/person/booking locks. The snapshot above is pre-fence.
      tripRevisionFence: true,
      shopMaterialFence: true,
    },
    async (tx) => {
      const [currentSnapshot] = await tx
        .select({ trip: getViewSelectedFields(trips), shop: shops })
        .from(trips)
        .innerJoin(shops, eq(shops.id, trips.shopId))
        .where(and(eq(trips.id, trip.id), eq(trips.shopId, shop.id)))
        .limit(1);
      const currentMeetingPoint = currentSnapshot
        ? meetingPointForMessage(meetingPointOfRows(currentSnapshot.shop, currentSnapshot.trip))
        : null;
      const snapshotMeetingPoint = meetingPointForMessage(meetingPointOfRows(shop, trip));
      if (
        currentSnapshot?.trip.status !== "scheduled" ||
        currentSnapshot.trip.isRehearsal ||
        currentSnapshot.trip.revision !== trip.revision ||
        currentSnapshot.trip.startsAt.getTime() !== trip.startsAt.getTime() ||
        currentSnapshot.trip.endsAt.getTime() !== trip.endsAt.getTime() ||
        notificationTripTitle(currentSnapshot.trip.title) !== notificationTripTitle(trip.title) ||
        currentSnapshot.trip.courseId !== trip.courseId ||
        currentSnapshot.shop.name !== shop.name ||
        currentSnapshot.shop.timezone !== shop.timezone ||
        currentSnapshot.shop.defaultLocale !== shop.defaultLocale ||
        (!trip.courseId && currentSnapshot.shop.dockCallMinutes !== shop.dockCallMinutes) ||
        JSON.stringify(currentMeetingPoint) !== JSON.stringify(snapshotMeetingPoint)
      ) {
        return "stale" as const;
      }
      const [current] = await tx
        .select({ identityUnconfirmedAt: bookings.identityUnconfirmedAt, status: bookings.status })
        .from(bookings)
        .where(and(eq(bookings.id, booking.id), eq(bookings.shopId, shop.id)))
        .limit(1);
      if (!current || !seatIsHeld(current.status)) return "skipped" as const;
      if (current.identityUnconfirmedAt) {
        await tx
          .update(bookings)
          .set({
            rescheduleMissedFrom: sql`coalesce(${bookings.rescheduleMissedFrom}, ${input.previousStartsAt.toISOString()}::timestamptz)`,
            rescheduleMissedPlace: input.meetingPoint
              ? true
              : sql`${bookings.rescheduleMissedPlace}`,
          })
          .where(and(eq(bookings.id, booking.id), eq(bookings.shopId, shop.id)));
        return "identity-held" as const;
      }
      return tellSeatWithinFence(tx, input);
    },
  );
  if (result !== null) return result;
  // The erasure fence also refuses a contact that changed after the initial
  // seat scan. Re-hold only when the same live person still owns the same
  // active seat; erasure, reassignment, cancellation and trip changes remain
  // suppressed. This read authorizes no send: the next dispatch rechecks under
  // the full fence using the new contact snapshot.
  return (await activeSeatContactChanged(db, { shop, trip, booking, person }))
    ? "stale"
    : "skipped";
}

async function activeSeatContactChanged(
  db: AppDb,
  input: {
    shop: typeof shops.$inferSelect;
    trip: typeof tripsWithDeleted.$inferSelect;
    booking: typeof bookings.$inferSelect;
    person: typeof peopleWithRemoved.$inferSelect;
  },
): Promise<boolean> {
  const [current] = await db
    .select({
      personId: people.id,
      email: bookingAddress(people),
      phone: people.phone,
      anonymizedAt: people.anonymizedAt,
      mergedIntoPersonId: people.mergedIntoPersonId,
      tripId: bookings.tripId,
      status: bookings.status,
    })
    .from(bookings)
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, input.shop.id)))
    .where(and(eq(bookings.id, input.booking.id), eq(bookings.shopId, input.shop.id)))
    .limit(1);
  return Boolean(
    current &&
      current.personId === input.person.id &&
      current.tripId === input.trip.id &&
      seatIsHeld(current.status) &&
      !current.anonymizedAt &&
      !current.mergedIntoPersonId &&
      (current.email !== input.person.email || current.phone !== input.person.phone),
  );
}

async function tellSeatWithinFence(
  db: DbExecutor,
  input: {
    shop: typeof shops.$inferSelect;
    trip: typeof tripsWithDeleted.$inferSelect;
    booking: typeof bookings.$inferSelect;
    person: typeof peopleWithRemoved.$inferSelect;
    previousStartsAt: Date;
    meetingPoint: ReturnType<typeof meetingPointForMessage> | undefined;
    channels: SeatChannels;
    now: Date;
    seatMovedAt?: Date;
  },
): Promise<"told" | "failed"> {
  const {
    shop,
    trip,
    booking,
    person,
    previousStartsAt,
    meetingPoint,
    channels,
    now,
    seatMovedAt,
  } = input;
  const phone = smsRecipient(person.phone);
  // Nowhere to send it: recorded, and no readiness capability minted for a
  // link nobody will receive (the order `src/features/messages/reminders.ts` keeps).
  if (!person.email && !phone) {
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.id,
      kind: "trip_rescheduled",
      delivery: { status: "not_configured" },
    });
    return "failed";
  }
  const locale = recipientLocale(person.locale, shop.defaultLocale);
  // A STOP-listed phone-only seat mints nothing; the one-seat path
  // checks here what the whole-departure path checks in a batch.
  const refusedText =
    !person.email && Boolean(phone) && !channels.whatsApp && (await isSmsOptedOut(db, phone ?? ""));
  const capability =
    channels.origin && !refusedText
      ? await issueBookingCapability(db, {
          shopId: shop.id,
          bookingId: booking.id,
          purpose: "readiness",
          expectedPersonId: person.id,
          expectedTripId: trip.id,
          now,
          delivered: true,
        })
      : null;
  // The link is the booking's one live delivered link: a send
  // that did not go leaves it as it was, for the next send to carry.
  const settle = async (delivery: NotificationDelivery): Promise<"told" | "failed"> =>
    delivery.status === "sent" ? "told" : "failed";
  const readinessUrl = capability
    ? new URL(readinessLinkPath(capability.token), `${channels.origin}/`).toString()
    : undefined;
  const smsBody = rescheduledText({
    locale,
    shopName: shop.name,
    timezone: shop.timezone,
    trip,
    seatMoved: Boolean(seatMovedAt),
    // A save that moved only the meeting point says the place alone.
    timeMoved: previousStartsAt.getTime() !== trip.startsAt.getTime(),
    meetingPoint,
    readinessUrl,
  });
  const courtesy = phone
    ? {
        to: phone,
        body: smsBody,
        locale,
        shopName: shop.name,
      }
    : null;

  if (person.email) {
    const delivery = await sendAndRecordNotification(
      db,
      {
        kind: "trip_rescheduled",
        bookingId: booking.id,
        shopId: shop.id,
        to: person.email,
        locale,
        diverName: person.fullName,
        shopName: shop.name,
        tripTitle: trip.title,
        previousStartsAt,
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        timezone: shop.timezone,
        ...(trip.courseId ? {} : { dockCallMinutes: shop.dockCallMinutes }),
        ...(seatMovedAt ? { seatMovedAt } : {}),
        revision: trip.revision,
        meetingPointSnapshot: meetingPointForMessage(meetingPointOfRows(shop, trip)),
        ...(meetingPoint ? { meetingPoint } : {}),
        ...(readinessUrl ? { readinessUrl } : {}),
      },
      { provider: channels.emailProvider, signal: notificationProviderSignal() },
    );
    // The courtesy text rides a delivered email, as the reminders' does; its
    // own result is not recorded over the email's.
    if (delivery.status === "sent" && courtesy) {
      await sendCourtesyMessage(
        courtesy,
        {
          sms: channels.smsProvider,
          whatsapp: channels.whatsApp,
        },
        { signal: notificationProviderSignal() },
      );
    }
    return settle(delivery);
  } else if (courtesy) {
    const { delivery } = await sendCourtesyMessage(
      courtesy,
      {
        sms: channels.smsProvider,
        whatsapp: channels.whatsApp,
      },
      { signal: notificationProviderSignal() },
    );
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.id,
      kind: "trip_rescheduled",
      delivery,
    });
    return settle(delivery);
  }
  return settle({ status: "failed", retryable: false });
}

/**
 * **One seat moved to another departure** (ADR 20261013-staff-move-a-seat):
 * the current schedule notice, to that seat alone. It does not state the old
 * departure's start because delivery history does not prove that was the
 * diver's known time. Sent at once rather than held, because the staffer who
 * moved the seat is the person the diver asked; nothing is sent when the time
 * did not change, the departure is a rehearsal, or the seat's identity is held.
 */
export async function sendSeatMoveNotice(
  db: AppDb,
  input: { shopId: string; bookingId: string; fromTripId: string; movedAt: Date },
  options: SendRescheduleNoticesOptions = {},
): Promise<"told" | "failed" | "skipped"> {
  const now = options.now ?? nowDate();
  const [row] = await db
    .select({
      trip: getViewSelectedFields(trips),
      shop: shops,
      booking: bookings,
      person: bookingRecipient(people),
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, input.shopId)))
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, input.shopId)))
    .where(
      and(
        eq(bookings.id, input.bookingId),
        eq(bookings.shopId, input.shopId),
        eq(bookings.status, "booked"),
        isNull(bookings.identityUnconfirmedAt),
        notRehearsal(trips),
      ),
    )
    .limit(1);
  if (row?.trip.status !== "scheduled") return "skipped";
  // Read regardless of state: a seat moved off a departure that was since
  // stood down still left from that time and place.
  const [from] = await db
    .select()
    .from(includingDeleted(tripsWithDeleted))
    .where(
      and(eq(tripsWithDeleted.id, input.fromTripId), eq(tripsWithDeleted.shopId, input.shopId)),
    )
    .limit(1);
  if (!from) return "skipped";
  if (row.trip.startsAt.getTime() === from.startsAt.getTime()) return "skipped";
  if (row.trip.startsAt.getTime() <= now.getTime()) return "skipped";
  const meetingPoint = meetingPointForMessage(meetingPointOfRows(row.shop, row.trip));
  const meetingPointMoved =
    JSON.stringify(meetingPoint) !==
    JSON.stringify(meetingPointForMessage(meetingPointOfRows(row.shop, from)));
  const result = await tellSeat(db, {
    ...row,
    previousStartsAt: from.startsAt,
    // Only when it differs: the email says "We meet somewhere new, too."
    meetingPoint: meetingPointMoved ? meetingPoint : undefined,
    channels: await seatChannels(db, input.shopId, options),
    now,
    seatMovedAt: input.movedAt,
  });
  return result === "identity-held" || result === "stale" ? "skipped" : result;
}

/**
 * **The notice a held seat missed, sent once staff confirm the diver**.
 *
 * `sendRescheduleNotices` skips a seat whose identity is held, and leaves the
 * start the seat last knew on the booking (`reschedule_missed_from`). When the
 * hold clears (`confirmBookingIdentity`, or a split that gives the seat its own
 * record) this sends the same notice that seat would have had, to the address
 * on the person it now belongs to.
 *
 * **Exactly once, and not lost.** The columns are claimed and cleared in one statement before
 * anything is sent, so a second confirm, a retry or a race finds nothing owed. A send that
 * does not go puts the claim back, so the next confirm tries again.
 * A seat still held, no longer on the boat, on a departure that has left or is
 * a rehearsal, or back at the start it knew with the place unmoved, sends
 * nothing; the claim is cleared in each case because nothing is owed.
 */
export async function sendMissedRescheduleNotice(
  db: AppDb,
  input: { shopId: string; bookingId: string },
  options: SendRescheduleNoticesOptions = {},
): Promise<"told" | "failed" | "nothing"> {
  const now = options.now ?? nowDate();
  const owed = await db.transaction(async (tx) => {
    const [row] = await lockSeatRows(
      tx
        .select({ from: bookings.rescheduleMissedFrom, place: bookings.rescheduleMissedPlace })
        .from(bookings)
        .where(
          and(
            eq(bookings.id, input.bookingId),
            eq(bookings.shopId, input.shopId),
            isNotNull(bookings.rescheduleMissedFrom),
            isNull(bookings.identityUnconfirmedAt),
          ),
        ),
    );
    if (!row?.from) return null;
    await tx
      .update(bookings)
      .set({ rescheduleMissedFrom: null, rescheduleMissedPlace: false })
      .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)));
    return { from: row.from, place: row.place };
  });
  if (!owed) return "nothing";

  const [row] = await db
    .select({
      trip: getViewSelectedFields(trips),
      shop: shops,
      booking: bookings,
      person: bookingRecipient(people),
    })
    .from(bookings)
    .innerJoin(trips, and(eq(trips.id, bookings.tripId), eq(trips.shopId, input.shopId)))
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .innerJoin(people, and(eq(people.id, bookings.personId), eq(people.shopId, input.shopId)))
    .where(
      and(
        eq(bookings.id, input.bookingId),
        eq(bookings.shopId, input.shopId),
        seatHeld,
        notRehearsal(trips),
      ),
    )
    .limit(1);
  if (row?.trip.status !== "scheduled") return "nothing";
  const timeMoved = owed.from.getTime() !== row.trip.startsAt.getTime();
  // Moved and moved back while the seat was held, with the place unmoved.
  if (!timeMoved && !owed.place) return "nothing";
  if (!(await stillAhead(db, row.trip, now))) return "nothing";
  // A notice that did not go, by a refusal or a throw, is still owed: put the
  // claim back, keeping any earlier start a later skip has recorded since.
  const putBack = () =>
    db
      .update(bookings)
      .set({
        rescheduleMissedFrom: sql`coalesce(${bookings.rescheduleMissedFrom}, ${owed.from.toISOString()}::timestamptz)`,
        rescheduleMissedPlace: owed.place ? true : sql`${bookings.rescheduleMissedPlace}`,
      })
      .where(and(eq(bookings.id, input.bookingId), eq(bookings.shopId, input.shopId)));
  let told: "told" | "failed" | "identity-held" | "skipped";
  try {
    const result = await tellSeat(db, {
      ...row,
      previousStartsAt: owed.from,
      meetingPoint: owed.place
        ? meetingPointForMessage(meetingPointOfRows(row.shop, row.trip))
        : undefined,
      channels: await seatChannels(db, input.shopId, options),
      now,
    });
    told = result === "stale" ? "skipped" : result;
  } catch (error) {
    await putBack();
    throw error;
  }
  if (told !== "told") await putBack();
  return told === "told" ? "told" : "failed";
}
