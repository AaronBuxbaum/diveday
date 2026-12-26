import { DEMO_GEAR_FLEET } from "@/content/demo-gear";
import type { DbExecutor } from "@/db/client";
import {
  type bookings,
  gearItems,
  gearReservations,
  gearServiceEvents,
  type tripsWithDeleted,
} from "@/db/schema";
import { tripReservationWindow } from "@/lib/gear/gear";
import {
  type CalendarDate,
  calendarDateInTimezone,
  shiftCalendarDate,
  shiftCalendarDateMonths,
} from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * The rental fleet on the wall: a demo-sized slice of the tagged units a Key
 * Largo shop owns (a real one runs several times this many cylinders), most
 * freshly serviced, one pulled to the bench, one tank with a visual
 * inspection coming due — the ordinary texture of a fleet, not a shop on its
 * worst day (trouble states are seeded per test through
 * a fact through `/api/test/shop`, never here). A few units are reserved
 * against the upcoming wreck trip so the register and that departure's prep
 * page have a live assignment to show. Dates are relative to the (frozen in
 * e2e) clock so every render is pixel-stable.
 */
export async function seedGear(
  db: DbExecutor,
  shopId: string,
  ctx: {
    timezone: string;
    tripRows: (typeof tripsWithDeleted.$inferSelect)[];
    bookingRows: (typeof bookings.$inferSelect)[];
  },
): Promise<void> {
  const today = calendarDateInTimezone(nowDate(), ctx.timezone);

  const inserted = await db
    .insert(gearItems)
    .values(
      DEMO_GEAR_FLEET.map((unit) => ({
        shopId,
        kind: unit.kind,
        label: unit.label,
        size: unit.size ?? null,
        serialNumber: unit.serialNumber ?? null,
        brandModel: unit.brandModel ?? null,
        status: unit.status ?? ("in_service" as const),
        serviceNote: unit.serviceNote ?? null,
      })),
    )
    .returning({ id: gearItems.id, kind: gearItems.kind, label: gearItems.label });
  const byLabel = new Map(inserted.map((unit) => [unit.label, unit]));
  const idOf = (label: string) => {
    const unit = byLabel.get(label);
    if (!unit) throw new Error(`seed-gear: unit ${label} missing`);
    return unit.id;
  };

  await db.insert(gearServiceEvents).values(careHistory(shopId, today, idOf));

  await reserveForTheWreck(db, shopId, ctx, idOf);
}

// Care history: regulators and BCDs on an annual bench cycle at staggered
// dates, tanks on VIP + hydro clocks and an O2 cleaning. AL80-03's
// inspection lands inside the due-soon window so the register shows the
// amber grammar without putting a row on Today; Reg #4's pull is recorded
// as the condition note that benched it.
function careHistory(
  shopId: string,
  today: CalendarDate,
  idOf: (label: string) => string,
): (typeof gearServiceEvents.$inferInsert)[] {
  const months = (count: number) => shiftCalendarDateMonths(today, count);
  const serviceRows: (typeof gearServiceEvents.$inferInsert)[] = [];
  const annual = (label: string, kind: "service" | "visual_inspection", monthsAgo: number) => {
    serviceRows.push({
      shopId,
      gearItemId: idOf(label),
      kind,
      servicedOn: months(-monthsAgo),
      nextDueOn: months(12 - monthsAgo),
    });
  };
  for (const [index, label] of ["Reg #1", "Reg #2", "Reg #3", "Reg #5"].entries()) {
    annual(label, "service", 2 + index);
  }
  for (const [index, label] of [
    "BCD #1",
    "BCD #2",
    "BCD #3",
    "BCD #4",
    "BCD #5",
    "BCD #6",
  ].entries()) {
    annual(label, "service", 3 + index);
  }
  for (const label of ["Computer #1", "Computer #2"]) {
    annual(label, "service", 5);
  }
  const tankLabels = [
    "AL80-01",
    "AL80-02",
    "AL80-03",
    "AL80-04",
    "AL80-05",
    "AL80-06",
    "AL63-01",
    "AL63-02",
  ];
  for (const [index, label] of tankLabels.entries()) {
    // AL80-03 (index 2): VIP due in three weeks — visibly coming due, not yet urgent.
    const vipDue =
      label === "AL80-03" ? shiftCalendarDate(today, 21) : months(12 - ((index * 2) % 10) - 1);
    serviceRows.push({
      shopId,
      gearItemId: idOf(label),
      kind: "visual_inspection",
      servicedOn: shiftCalendarDateMonths(vipDue, -12),
      nextDueOn: vipDue,
    });
    serviceRows.push({
      shopId,
      gearItemId: idOf(label),
      kind: "hydro_test",
      servicedOn: months(-((index % 4) * 9) - 6),
      nextDueOn: months(60 - (index % 4) * 9 - 6),
    });
    // O2 cleaning, so the counter's EANx warning tells tanks
    // apart: most were cleaned a month after their VIP, which keeps the VIP
    // the register's nearest clock. AL80-06's cleaning ran out last season,
    // written without a due date as a paper card often is, so the register's
    // service-due view stays as it was and only an EANx fill hears about it.
    // AL63-01 never had one.
    if (label === "AL63-01") continue;
    if (label === "AL80-06") {
      serviceRows.push({
        shopId,
        gearItemId: idOf(label),
        kind: "o2_clean",
        servicedOn: months(-14),
      });
      continue;
    }
    serviceRows.push({
      shopId,
      gearItemId: idOf(label),
      kind: "o2_clean",
      servicedOn: shiftCalendarDateMonths(vipDue, -11),
      nextDueOn: shiftCalendarDateMonths(vipDue, 1),
    });
  }
  serviceRows.push({
    shopId,
    gearItemId: idOf("Reg #4"),
    kind: "note",
    servicedOn: shiftCalendarDate(today, -2),
    note: "Pulled from the wall — free-flow reported after the morning boat.",
  });
  return serviceRows;
}

// A few units already spoken for on the upcoming wreck trip, so the
// register's "where it is" column and that trip's prep page both have a
// live assignment to show from day one.
async function reserveForTheWreck(
  db: DbExecutor,
  shopId: string,
  ctx: Parameters<typeof seedGear>[2],
  idOf: (label: string) => string,
): Promise<void> {
  const wreck = ctx.tripRows.find((trip) => trip.title === "Wreck Trip — Spiegel Grove");
  if (!wreck) return;
  const wreckBookings = ctx.bookingRows
    .filter((booking) => booking.tripId === wreck.id && booking.status !== "cancelled")
    .slice(0, 2);
  const [firstBooking, secondBooking] = wreckBookings;
  if (!firstBooking) return;

  const window = tripReservationWindow(wreck, ctx.timezone);
  const reservationRows: (typeof gearReservations.$inferInsert)[] = [
    {
      shopId,
      gearItemId: idOf("BCD #2"),
      bookingId: firstBooking.id,
      reservedFrom: window.from,
      reservedUntil: window.until,
    },
    {
      shopId,
      gearItemId: idOf("3mm #1"),
      bookingId: firstBooking.id,
      reservedFrom: window.from,
      reservedUntil: window.until,
    },
    {
      shopId,
      gearItemId: idOf("Reg #1"),
      bookingId: firstBooking.id,
      reservedFrom: window.from,
      reservedUntil: window.until,
    },
  ];
  if (secondBooking) {
    reservationRows.push({
      shopId,
      gearItemId: idOf("BCD #5"),
      bookingId: secondBooking.id,
      reservedFrom: window.from,
      reservedUntil: window.until,
    });
  }
  await db.insert(gearReservations).values(reservationRows);
}
