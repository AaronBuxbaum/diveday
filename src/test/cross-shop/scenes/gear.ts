import type { AppDb } from "@/db/client";
import {
  gearItemKindsById,
  listAvailableGearUnits,
  openServiceConcerns,
} from "@/db/gear/gear-availability";
import { restoreGearItem } from "@/db/gear/gear-items";
import { listDeletedGearItems, listOpenReservations } from "@/db/gear/gear-register";
import {
  checkOutTripGearSet,
  countOpenTripGearReservations,
  pullReturnedUnitsForService,
  releaseUnclaimedGearReservations,
  releaseUnclaimedGearReservationsForTrips,
  reserveGearUnit,
  returnTripGearSet,
  rewindowTripGearReservations,
} from "@/db/gear/gear-reservations";
import {
  fitAdjustedReturnTeaching,
  listGearDueBack,
  listOverdueGearReservations,
  listTripUnitsToCheckIn,
  returnTripGearUnit,
} from "@/db/gear/gear-returns";
import { recordGearService } from "@/db/gear/gear-service";
import { listGearServiceDue } from "@/db/gear/gear-service-due";
import {
  applyPaidRentalKindsToFit,
  confirmRentalFitSize,
  countFitsAskingForDroppedItems,
  fitConfirmationForDiver,
  getRentalFit,
  recordPaidRentalKinds,
  setNeedsStaffFit,
} from "@/db/gear/rental-fit";
import { gearItems, gearReservations, gearServiceEvents } from "@/db/schema";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

const DAY_MS = 86_400_000;

function dayFrom(now: Date, days: number) {
  return calendarDateInTimezone(new Date(now.getTime() + days * DAY_MS), "UTC");
}

async function rented(db: AppDb, a: ShopA) {
  const diver = await insertPerson(db, a.shopId, { fullName: "Gear Diver" });
  const trip = await insertTrip(db, a.shopId, { title: "Gear reef", startsAt: a.startsAt });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  const unit = async (
    kind: (typeof gearItems.$inferInsert)["kind"],
    label: string,
    over: Partial<typeof gearItems.$inferInsert> = {},
  ) => {
    const [item] = await db
      .insert(gearItems)
      .values({ shopId: a.shopId, kind, label, size: "M", ...over })
      .returning({ id: gearItems.id });
    if (!item) throw new Error("no gear unit was written");
    return item.id;
  };
  const reserve = async (
    gearItemId: string,
    from: number,
    until: number,
    over: Partial<typeof gearReservations.$inferInsert> = {},
  ) => {
    const [reservation] = await db
      .insert(gearReservations)
      .values({
        shopId: a.shopId,
        gearItemId,
        bookingId: booking.id,
        reservedFrom: dayFrom(a.now, from),
        reservedUntil: dayFrom(a.now, until),
        ...over,
      })
      .returning({ id: gearReservations.id });
    if (!reservation) throw new Error("no gear reservation was written");
    return reservation.id;
  };
  const outId = await unit("wetsuit", "Swept wetsuit");
  const waitingId = await unit("bcd", "Swept BCD");
  const fittedId = await unit("fins", "Swept fins");
  const flaggedId = await unit("regulator", "Swept regulator");
  const spareId = await unit("mask", "Swept mask");
  const deletedId = await unit("boots", "Swept boots", {
    deletedAt: a.now,
    deletedByPersonId: a.staffId,
  });
  const lateId = await reserve(outId, -3, -1, { checkedOutAt: a.now });
  await reserve(waitingId, 30, 31);
  const returned = { checkedOutAt: a.now, returnedAt: a.now };
  const fittedReservationId = await reserve(fittedId, -5, -4, {
    ...returned,
    returnOutcome: "fit_adjusted",
  });
  await reserve(flaggedId, -5, -4, {
    ...returned,
    returnOutcome: "service_concern",
    returnNote: "Free flow",
  });
  await db.insert(gearServiceEvents).values({
    shopId: a.shopId,
    gearItemId: spareId,
    kind: "service",
    servicedOn: dayFrom(a.now, -400),
    nextDueOn: dayFrom(a.now, -30),
  });
  await confirmRentalFitSize(db, {
    shopId: a.shopId,
    personId: diver.id,
    kind: "bcd",
    size: "M",
    confirmedByPersonId: a.staffId,
  });
  await recordPaidRentalKinds(db, { shopId: a.shopId, bookingId: booking.id, kinds: ["fins"] });
  await applyPaidRentalKindsToFit(db, { shopId: a.shopId, bookingId: booking.id });
  return {
    personId: diver.id,
    tripId: trip.id,
    bookingId: booking.id,
    outId,
    waitingId,
    flaggedId,
    spareId,
    deletedId,
    lateId,
    fittedReservationId,
  };
}

export const GEAR_SCENES: readonly Scene[] = [
  scene(rented, ({ shopId, staffId, now }, gear) => {
    const window = { from: dayFrom(now, 40), until: dayFrom(now, 41) };
    const seat = { shopId, bookingId: gear.bookingId };
    return [
      call(openServiceConcerns, shopId, [{ id: gear.flaggedId, kind: "regulator" }]),
      call(listAvailableGearUnits, shopId, { ...window, todayLocal: dayFrom(now, 0) }),
      call(gearItemKindsById, shopId, [gear.spareId]),
      call(restoreGearItem, { shopId, gearItemId: gear.deletedId }),
      call(listOpenReservations, shopId, [gear.outId]),
      call(listDeletedGearItems, shopId),
      call(reserveGearUnit, {
        shopId,
        gearItemId: gear.spareId,
        bookingId: gear.bookingId,
        reservedFrom: window.from,
        reservedUntil: window.until,
        screen: { proposed: false, assignAnyway: true },
      }),
      call(pullReturnedUnitsForService, {
        shopId,
        outcome: "service_concern",
        note: "Torn strap",
        returnedGearItemIds: [gear.spareId],
        pullGearItemIds: [gear.spareId],
      }),
      call(rewindowTripGearReservations, { shopId, tripId: gear.tripId, window }),
      call(checkOutTripGearSet, seat),
      call(returnTripGearSet, { ...seat, outcome: "all_good" }),
      call(releaseUnclaimedGearReservations, seat),
      call(releaseUnclaimedGearReservationsForTrips, { shopId, tripIds: [gear.tripId] }),
      call(countOpenTripGearReservations, shopId, gear.tripId),
      call(listGearDueBack, shopId, dayFrom(now, -1)),
      call(listOverdueGearReservations, shopId, dayFrom(now, 0)),
      call(fitAdjustedReturnTeaching, { shopId, reservationId: gear.fittedReservationId }),
      call(listTripUnitsToCheckIn, shopId, gear.tripId),
      call(returnTripGearUnit, {
        shopId,
        tripId: gear.tripId,
        reservationId: gear.lateId,
        outcome: "all_good",
      }),
      call(recordGearService, {
        shopId,
        gearItemId: gear.spareId,
        kind: "service",
        servicedOn: dayFrom(now, 0),
      }),
      call(listGearServiceDue, shopId, dayFrom(now, 0), 30),
      call(confirmRentalFitSize, {
        shopId,
        personId: gear.personId,
        kind: "wetsuit",
        size: "L",
        confirmedByPersonId: staffId,
      }),
      call(recordPaidRentalKinds, { ...seat, kinds: ["mask"] }),
      call(countFitsAskingForDroppedItems, shopId, []),
      call(setNeedsStaffFit, { shopId, personId: gear.personId, needed: true }),
      call(fitConfirmationForDiver, shopId, gear.personId),
      call(getRentalFit, shopId, gear.personId),
      call(applyPaidRentalKindsToFit, seat),
    ];
  }),
];
