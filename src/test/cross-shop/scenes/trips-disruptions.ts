import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { connectShopWhatsAppAccount } from "@/db/messages/whatsapp-accounts";
import {
  bookings,
  recoveryActivities,
  recoveryActivityOffers,
  recoveryActivityParticipants,
  tripBlowoutDivers,
  tripBlowouts,
  tripsWithDeleted,
} from "@/db/schema";
import {
  currentBlowoutOffers,
  listNonBoatOfferOptions,
  scopedNonBoatPreferenceIds,
  scopedWeatherCallTripIds,
} from "@/db/trips/blowout-alternatives";
import { getDayBlowoutPage, getTripBlowout, tripBlowoutCause } from "@/db/trips/blowouts/reads";
import { sendConditionsNotices } from "@/db/trips/conditions-notices";
import { departureCallTexter } from "@/db/trips/departure-call-texts";
import { publicRecoveryActivity, readRecoveryActivities } from "@/db/trips/recovery-activities";
import { reconcileRecoveryActivityIdentity } from "@/db/trips/recovery-activities-merge";
import { rememberUnnotifiedTripStart } from "@/db/trips/trip-reschedule-marker";
import {
  heldRescheduleIsPlaceOnly,
  sendMissedRescheduleNotice,
  sendRescheduleNotices,
  sendSeatMoveNotice,
} from "@/db/trips/trip-rescheduled";
import { seatChannels, tellSeat } from "@/db/trips/trip-rescheduled-seat";
import { listMinimumNotMetRecipients } from "@/db/trips/trips-minimum";
import type { SmsProvider } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { openDoor } from "@/test/fakes";
import { insertPerson } from "@/test/rows";
import { call, read, type Scene, scene } from "../scene";
import { connection } from "./messages-inbox";
import { assignCrew, fromNow, insertReachableDiver, insertScheduledTrip } from "./trips-rows";

const minimumNotMetScene = scene(
  async (db, a) => {
    const trip = await insertScheduledTrip(db, a, fromNow(24));
    await insertReachableDiver(db, a, trip.id);
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns(a.now))
      .where(eq(tripsWithDeleted.id, trip.id));
    return trip;
  },
  ({ shopId }, trip) => [call(listMinimumNotMetRecipients, shopId, trip.id)],
);

const blowoutScene = scene(
  async (db, a) => {
    const trip = await insertScheduledTrip(db, a, fromNow(24));
    await assignCrew(db, a, trip.id);
    const { person, booking } = await insertReachableDiver(db, a, trip.id);
    const shore = await insertScheduledTrip(db, a, fromNow(96), { diveMode: "shore" });
    const survivor = await insertPerson(db, a.shopId);
    const [blowout] = await db
      .insert(tripBlowouts)
      .values({ shopId: a.shopId, tripId: trip.id, calledByPersonId: a.staffId, calledAt: a.now })
      .returning();
    if (!blowout) throw new Error("no blowout");
    const [diver] = await db
      .insert(tripBlowoutDivers)
      .values({
        shopId: a.shopId,
        blowoutId: blowout.id,
        bookingId: booking.id,
        personId: person.id,
        offeredTripIds: [shore.id],
      })
      .returning();
    if (!diver) throw new Error("no blowout diver");
    const activityId = randomUUID();
    await db.insert(recoveryActivities).values({
      id: activityId,
      shopId: a.shopId,
      blowoutId: blowout.id,
      title: "Swept shore dive",
      startsAt: fromNow(120),
      endsAt: fromNow(123),
      location: "Swept beach",
      capacity: 4,
      coordinatorPersonId: a.staffId,
      createdByPersonId: a.staffId,
      arrangementsConfirmedByPersonId: a.staffId,
    });
    await db.insert(recoveryActivityOffers).values({
      id: randomUUID(),
      shopId: a.shopId,
      activityId,
      blowoutDiverId: diver.id,
      actorPersonId: a.staffId,
      snapshot: {
        title: "Swept shore dive",
        startsAt: fromNow(120).toISOString(),
        endsAt: fromNow(123).toISOString(),
        location: "Swept beach",
        revision: 0,
      },
    });
    await db.insert(recoveryActivityParticipants).values({
      shopId: a.shopId,
      activityId,
      personId: person.id,
      blowoutDiverId: diver.id,
      status: "confirmed",
      confirmedByPersonId: a.staffId,
    });
    return { trip, shore, person, survivor, blowout, activityId };
  },
  ({ shopId, staffId }, { trip, shore, person, survivor, blowout, activityId }) => {
    const bounds = { from: fromNow(0), to: fromNow(48) };
    return [
      call(scopedNonBoatPreferenceIds, shopId, [shore.id], []),
      call(scopedWeatherCallTripIds, shopId, [trip.id]),
      call(listNonBoatOfferOptions, shopId, nowDate()),
      call(currentBlowoutOffers, {
        shopId,
        tripId: trip.id,
        now: nowDate(),
        diver: {
          evidence: { certifications: [], specialtyCertifications: [], nitroxCertifications: [] },
          identityUnconfirmed: true,
          bookedTripIds: [],
          participantType: "diver",
        },
        preferredTripIds: [shore.id],
        alsoCalled: [],
      }),
      call(getDayBlowoutPage, shopId, {
        bounds,
        submitted: [trip.id],
        reviewing: true,
        now: nowDate(),
      }),
      call(getTripBlowout, shopId, trip.id),
      call(tripBlowoutCause, shopId, trip.id),
      call(readRecoveryActivities, shopId, blowout.id),
      call(publicRecoveryActivity, shopId, activityId),
      call(reconcileRecoveryActivityIdentity, {
        shopId,
        sourcePersonId: person.id,
        survivorPersonId: survivor.id,
        actorPersonId: staffId,
      }),
    ];
  },
);

const noticeScene = scene(
  async (db, a) => {
    const trip = await insertScheduledTrip(db, a, fromNow(30), {
      conditionsHold: true,
      conditionsSummary: "Swept swell",
    });
    const diver = await insertReachableDiver(db, a, trip.id);
    const earlier = await insertScheduledTrip(db, a, fromNow(20));
    const missed = await insertReachableDiver(db, a, trip.id);
    await db
      .update(bookings)
      .set({ rescheduleMissedFrom: fromNow(20) })
      .where(eq(bookings.id, missed.booking.id));
    return { trip, diver, earlier, missed };
  },
  ({ shopId }, { trip, diver, earlier, missed }) => {
    const moved = {
      kind: "trip_rescheduled" as const,
      tripId: trip.id,
      previousStartsAt: earlier.startsAt.toISOString(),
      meetingPointMoved: false,
    };
    return [
      call(sendConditionsNotices, shopId, {
        kind: "conditions_notice",
        tripId: trip.id,
        call: "hold",
        calledAt: nowDate().toISOString(),
      }),
      call(heldRescheduleIsPlaceOnly, shopId, {
        ...moved,
        previousStartsAt: trip.startsAt.toISOString(),
        meetingPointMoved: true,
      }),
      call(sendRescheduleNotices, shopId, moved),
      call(sendSeatMoveNotice, {
        shopId,
        bookingId: diver.booking.id,
        fromTripId: earlier.id,
        movedAt: nowDate(),
      }),
      call(sendMissedRescheduleNotice, { shopId, bookingId: missed.booking.id }),
      call(rememberUnnotifiedTripStart, {
        shopId,
        tripId: trip.id,
        previousStartsAt: earlier.startsAt,
        now: nowDate(),
      }),
    ];
  },
);

const seatNoticeScene = scene(
  async (db, a) => {
    await connectShopWhatsAppAccount(db, connection(a.shopId));
    const trip = await insertScheduledTrip(db, a, fromNow(30));
    return { trip, ...(await insertReachableDiver(db, a, trip.id)) };
  },
  ({ shopId, shop, now }, { trip, booking, person }) => [
    read(seatChannels, [shopId, {}], (channels) => channels.whatsApp !== null),
    call(tellSeat, {
      shop,
      trip,
      booking,
      person,
      previousStartsAt: fromNow(20),
      meetingPoint: undefined,
      channels: {
        emailProvider: { send: async () => ({ status: "sent", providerMessageId: "swept" }) },
        smsProvider: openDoor(textAnyone),
        whatsApp: null,
        origin: "https://example.com",
      },
      now,
    }),
  ],
);

const textAnyone: SmsProvider = {
  configured: true,
  send: async () => ({ status: "sent", providerMessageId: "SMswept" }),
};

const rehearsalScene = scene(
  (db, a) =>
    db
      .update(tripsWithDeleted)
      .set({ isRehearsal: true, isPrivate: true })
      .where(eq(tripsWithDeleted.id, a.tripId)),
  ({ shopId, now }, _arranged, a) => [
    read(
      departureCallTexter,
      [
        { id: shopId, name: "Swept", timezone: "UTC" },
        a.tripId,
        "going",
        { smsProvider: textAnyone, whatsAppProviders: new Map() },
      ],
      (textTo) =>
        textTo({
          phone: "+13055550142",
          locale: "en-US",
          tripTitle: "Swept",
          startsAt: now,
          url: "https://example.com/swept",
        }),
    ),
  ],
);

export const BLOWOUT_SCENES: readonly Scene[] = [
  blowoutScene,
  minimumNotMetScene,
  noticeScene,
  rehearsalScene,
  seatNoticeScene,
];
