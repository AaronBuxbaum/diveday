import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { peopleMinorDeclared } from "@/db/bookings/minor-declared";
import type { AppDb, DbExecutor } from "@/db/client";
import { openGearReservation } from "@/db/gear/gear";
import { unshownOrder } from "@/db/platform/query-helpers";
import { asText } from "@/db/platform/sql-values";
import {
  gearItems,
  gearReservations,
  includingRemoved,
  people,
  peopleWithRemoved,
} from "@/db/schema/index";
import { getCurrentWaiverGeneration, listSignedWaiversByPerson } from "@/db/waivers/waivers";
import type { FillO2CleanGap } from "@/lib/gear/counter-rentals";
import type { GearItemKind, GearReturnOutcome } from "@/lib/gear/gear";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { type ShopWaiverStanding, shopWaiverStanding } from "@/lib/waivers/waiver-records-standing";
import { sameCounterRental } from "./gear-counter-rentals";

export type CounterRentalUnit = {
  reservationId: string;
  gearItemId: string;
  kind: GearItemKind;
  label: string;
  size: string | null;
  checkedOutAt: Date | null;
  returnedAt: Date | null;
  returnOutcome: GearReturnOutcome | null;
  /** The recorded gas, as oxygen percent (21 is air); null on anything but a tank. */
  fillO2Percent: number | null;
  /** The EANx went in without a current O2-clean record; null otherwise. */
  fillO2CleanGap: FillO2CleanGap | null;
  /** When and by whom the gas was recorded or last corrected (domain review A3). */
  fillRecordedAt: Date | null;
  fillRecordedByName: string | null;
};

export type CounterRentalTicket = {
  ticketId: string;
  personId: string;
  personName: string;
  reservedFrom: CalendarDate;
  reservedUntil: CalendarDate;
  createdAt: Date;
  orderId: string | null;
  units: CounterRentalUnit[];
};

/**
 * One counter rental, found from any of its reservation ids — the ticket's
 * read. Null for a booking-held reservation (that one prints from the trip's
 * slip), for another shop's id, and for a rental whose every unit has been
 * released. Deleted units stay on it: the ticket is a record of what went out.
 */
export async function getCounterRentalTicket(
  db: DbExecutor,
  shopId: string,
  reservationId: string,
): Promise<CounterRentalTicket | null> {
  const [anchor] = await db
    .select({ personId: gearReservations.personId })
    .from(gearReservations)
    .where(
      and(
        eq(gearReservations.id, reservationId),
        eq(gearReservations.shopId, shopId),
        isNull(gearReservations.bookingId),
        isNotNull(gearReservations.personId),
      ),
    )
    .limit(1);
  if (!anchor?.personId) return null;
  const rows = await counterRentalRows(db, shopId, {
    personId: anchor.personId,
    sameRentalAs: reservationId,
  });
  return groupCounterRentals(rows)[0] ?? null;
}

/**
 * A person's counter rentals that are still open — reserved or out — oldest
 * window first, for the diver record. A rental with every unit home is done
 * and leaves this list; its ticket stays readable.
 */
export async function listOpenCounterRentalsForPerson(
  db: AppDb,
  shopId: string,
  personId: string,
): Promise<CounterRentalTicket[]> {
  const rows = await counterRentalRows(db, shopId, { personId, openOnly: true });
  return groupCounterRentals(rows);
}

/**
 * The counter rental billed on this order, as a ticket id to link to, or null.
 * The order page's way back to what it paid for.
 */
export async function counterRentalTicketIdForOrder(
  db: AppDb,
  shopId: string,
  orderId: string,
): Promise<string | null> {
  const [row] = await db
    .select({ id: gearReservations.id })
    .from(gearReservations)
    .where(and(eq(gearReservations.shopId, shopId), eq(gearReservations.orderId, orderId)))
    .orderBy(...unshownOrder(asc(gearReservations.createdAt), asc(gearReservations.id)))
    .limit(1);
  return row?.id ?? null;
}

type CounterRentalRow = CounterRentalUnit & {
  personId: string;
  personName: string;
  reservedFrom: CalendarDate;
  reservedUntil: CalendarDate;
  createdAt: Date;
  rentalKey: string;
  orderId: string | null;
};

async function counterRentalRows(
  db: DbExecutor,
  shopId: string,
  filter: {
    personId: string;
    /** Only the rows of the counter rental this reservation belongs to. */
    sameRentalAs?: string;
    openOnly?: boolean;
  },
): Promise<CounterRentalRow[]> {
  const fillRecorder = alias(includingRemoved(peopleWithRemoved), "fill_recorder");
  const rows = await db
    .select({
      reservationId: gearReservations.id,
      gearItemId: gearItems.id,
      kind: gearItems.kind,
      label: gearItems.label,
      size: gearItems.size,
      checkedOutAt: gearReservations.checkedOutAt,
      returnedAt: gearReservations.returnedAt,
      returnOutcome: gearReservations.returnOutcome,
      fillO2Percent: gearReservations.fillO2Percent,
      fillO2CleanGap: gearReservations.fillO2CleanGap,
      fillRecordedAt: gearReservations.fillRecordedAt,
      fillRecordedByName: fillRecorder.fullName,
      personId: peopleWithRemoved.id,
      personName: peopleWithRemoved.fullName,
      reservedFrom: gearReservations.reservedFrom,
      reservedUntil: gearReservations.reservedUntil,
      createdAt: gearReservations.createdAt,
      // The full-precision stamp, for grouping: two rentals a microsecond
      // apart are two rentals, which a millisecond `Date` cannot tell.
      rentalKey: sql`${gearReservations.createdAt}::text`.mapWith(asText),
      orderId: gearReservations.orderId,
    })
    .from(gearReservations)
    .innerJoin(
      gearItems,
      and(eq(gearItems.id, gearReservations.gearItemId), eq(gearItems.shopId, shopId)),
    )
    // The shop condition on the joined person is defense-in-depth, as on every
    // register read: the writer proves the person is this shop's.
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, gearReservations.personId),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .leftJoin(
      fillRecorder,
      and(
        eq(fillRecorder.id, gearReservations.fillRecordedByPersonId),
        eq(fillRecorder.shopId, shopId),
      ),
    )
    .where(
      and(
        eq(gearReservations.shopId, shopId),
        eq(gearReservations.personId, filter.personId),
        isNull(gearReservations.bookingId),
        filter.sameRentalAs ? sameCounterRental(shopId, filter.sameRentalAs) : undefined,
        filter.openOnly ? openGearReservation() : isNull(gearReservations.releasedAt),
      ),
    )
    .orderBy(
      asc(gearReservations.reservedFrom),
      asc(gearReservations.createdAt),
      asc(gearItems.kind),
      asc(gearItems.label),
    );
  return rows;
}

/** Rows in, rentals out: one per (person, transaction stamp), in row order. */
function groupCounterRentals(rows: readonly CounterRentalRow[]): CounterRentalTicket[] {
  const byKey = new Map<string, CounterRentalTicket>();
  for (const row of rows) {
    const key = `${row.personId}:${row.rentalKey}`;
    let rental = byKey.get(key);
    if (!rental) {
      rental = {
        ticketId: row.reservationId,
        personId: row.personId,
        personName: row.personName,
        reservedFrom: row.reservedFrom,
        reservedUntil: row.reservedUntil,
        createdAt: row.createdAt,
        orderId: row.orderId,
        units: [],
      };
      byKey.set(key, rental);
    }
    rental.orderId ??= row.orderId;
    rental.units.push({
      reservationId: row.reservationId,
      gearItemId: row.gearItemId,
      kind: row.kind,
      label: row.label,
      size: row.size,
      checkedOutAt: row.checkedOutAt,
      returnedAt: row.returnedAt,
      returnOutcome: row.returnOutcome,
      fillO2Percent: row.fillO2Percent,
      fillO2CleanGap: row.fillO2CleanGap,
      fillRecordedAt: row.fillRecordedAt,
      fillRecordedByName: row.fillRecordedByName,
    });
  }
  return [...byKey.values()];
}

/**
 * **Where each counter-rental holder stands with the shop's release**
 * (H-20261008-counter-rental-waiver-informs): the ticket and the Rentals list say it, and nothing
 * gates on
 * it. Read through the same `shopWaiverStanding` the diver record uses, because
 * the release belongs to the person — signed once, on any booking or on a link
 * sent from their record — so a counter has had a person's waiver to read all
 * along. Shop-scoped on every read; a person id from another shop answers
 * nothing, which the caller reads as "say nothing".
 *
 * The whole status, not just its state: a current release can stand over a
 * physician's earlier "not cleared" or an open referral (H-20261007-after-physician-says-no as amended),
 * and the counter says that warning as the manifest does.
 */
export async function counterRentalWaiverStandings(
  db: AppDb,
  input: { shopId: string; timezone: string; personIds: readonly string[] },
): Promise<Map<string, ShopWaiverStanding>> {
  const standings = new Map<string, ShopWaiverStanding>();
  const personIds = [...new Set(input.personIds)];
  if (personIds.length === 0) return standings;
  const now = nowDate();
  const [holders, signed, template, declaredPeople] = await Promise.all([
    db
      .select({ id: people.id, dateOfBirth: people.dateOfBirth })
      .from(people)
      .where(and(eq(people.shopId, input.shopId), inArray(people.id, personIds))),
    listSignedWaiversByPerson(db, input.shopId, personIds),
    getCurrentWaiverGeneration(db, input.shopId),
    // A counter rental has no seat, so it reads the booker's "Under 18" off
    // any of the holder's seats still ahead, as the diver
    // record does.
    peopleMinorDeclared(db, { shopId: input.shopId, personIds, now }),
  ]);
  for (const holder of holders) {
    const minorDeclared = declaredPeople.has(holder.id);
    standings.set(
      holder.id,
      shopWaiverStanding({
        personSignedWaivers: signed.get(holder.id) ?? [],
        currentTemplateVersion: template?.materialGeneration ?? null,
        signer: { dateOfBirth: holder.dateOfBirth, minorDeclared, timezone: input.timezone },
        now,
      }),
    );
  }
  return standings;
}
