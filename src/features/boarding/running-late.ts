import { and, asc, eq, gt, inArray, isNull, lte, ne, not, or } from "drizzle-orm";
import { seatCheckedIn } from "@/db/boarding/arrival-provenance";
import { leadMayActForParty, partyLead } from "@/db/bookings/held-party";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordDeskLine, recordDiverActivity } from "@/db/platform/operations";
import {
  bookings,
  includingDeleted,
  people,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { canSayRunningLate, RUNNING_LATE_LEAD_MS } from "@/lib/boarding/running-late";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import { pingCrewAboutDiver } from "./diver-pings";

/**
 * "Running late", written. Every door (the `/ready` link, a `LATE` reply, a `LATE` text) ends in one
 * guarded update: only an open seat (`canSayRunningLate`, re-checked in the `where`), and the first
 * statement stands. It gates nothing, so a channel authenticated by address alone may write it.
 */

export type RunningLateOutcome =
  | { status: "marked"; bookingId: string; at: Date }
  | { status: "already"; bookingId: string; at: Date }
  | { status: "closed" };

/** `saidAt` is the stored instant when the diver said it elsewhere; the window is checked at `now`. */
async function stamp(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  now: Date,
  saidAt: Date = now,
  actorPersonId?: string,
): Promise<RunningLateOutcome> {
  return db.transaction(async (tx) => {
    const [row] = await lockSeatRows(
      tx
        .select({
          status: bookings.status,
          checkedIn: seatCheckedIn,
          runningLateAt: bookings.runningLateAt,
          tripStatus: tripsWithDeleted.status,
          startsAt: tripsWithDeleted.startsAt,
        })
        .from(bookings)
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
        .where(
          and(
            eq(bookings.shopId, shopId),
            eq(tripsWithDeleted.shopId, shopId),
            eq(bookings.id, bookingId),
            isNull(tripsWithDeleted.deletedAt),
          ),
        ),
      { of: bookings },
    );
    if (!row) return { status: "closed" };
    if (
      !canSayRunningLate({
        bookingStatus: row.status,
        checkedIn: row.checkedIn,
        tripStatus: row.tripStatus,
        startsAt: row.startsAt,
        now,
      })
    ) {
      return { status: "closed" };
    }
    if (row.runningLateAt) return { status: "already", bookingId, at: row.runningLateAt };
    const [updated] = await tx
      .update(bookings)
      .set({ runningLateAt: saidAt })
      .where(
        and(
          eq(bookings.shopId, shopId),
          eq(bookings.id, bookingId),
          eq(bookings.status, "booked"),
          not(seatCheckedIn),
          isNull(bookings.runningLateAt),
        ),
      )
      .returning({
        at: bookings.runningLateAt,
        tripId: bookings.tripId,
        personId: bookings.personId,
      });
    if (updated?.at) {
      await recordDeskLine(tx, {
        shopId,
        tripId: updated.tripId,
        bookingId,
        subjectPersonId: updated.personId,
        actorPersonId,
        code: "desk_running_late",
        occurredAt: now,
      });
      return { status: "marked", bookingId, at: updated.at };
    }
    const [after] = await tx
      .select({ status: bookings.status, checkedIn: seatCheckedIn, at: bookings.runningLateAt })
      .from(bookings)
      .where(and(eq(bookings.shopId, shopId), eq(bookings.id, bookingId)))
      .limit(1);
    return after?.status === "booked" && !after.checkedIn && after.at
      ? { status: "already", bookingId, at: after.at }
      : { status: "closed" };
  });
}

/** This seat and, for a party organizer, the party's other open seats on the same boat. */
export async function markBookingRunningLate(
  db: AppDb,
  input: { shopId: string; bookingId: string; now: Date },
): Promise<RunningLateOutcome> {
  return pingWhenMarked(
    db,
    input.shopId,
    await stampWithParty(db, input.shopId, input.bookingId, input.now),
  );
}

export async function pingWhenMarked(
  db: AppDb,
  shopId: string,
  outcome: RunningLateOutcome,
): Promise<RunningLateOutcome> {
  if (outcome.status === "marked") {
    await pingCrewAboutDiver(db, { shopId, bookingId: outcome.bookingId, about: "late" });
  }
  return outcome;
}

/**
 * "I'm on time after all", from the same link: clears this seat and the party seats the tap stamped (same
 * instant). Only while the seat could still say it.
 */
export async function clearBookingRunningLate(
  db: AppDb,
  input: { shopId: string; bookingId: string; now: Date },
): Promise<{ status: "cleared" } | { status: "closed" }> {
  const [row] = await db
    .select({
      status: bookings.status,
      checkedIn: seatCheckedIn,
      runningLateAt: bookings.runningLateAt,
      tripStatus: trips.status,
      startsAt: trips.startsAt,
    })
    .from(bookings)
    .innerJoin(trips, eq(trips.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(trips.shopId, input.shopId),
        eq(bookings.id, input.bookingId),
      ),
    )
    .limit(1);
  if (
    !row?.runningLateAt ||
    !canSayRunningLate({
      bookingStatus: row.status,
      checkedIn: row.checkedIn,
      tripStatus: row.tripStatus,
      startsAt: row.startsAt,
      now: input.now,
    })
  ) {
    return { status: "closed" };
  }
  await db
    .update(bookings)
    .set({ runningLateAt: null })
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.status, "booked"),
        eq(bookings.runningLateAt, row.runningLateAt),
        or(eq(bookings.id, input.bookingId), eq(bookings.partyLeadBookingId, input.bookingId)),
      ),
    );
  return { status: "cleared" };
}

/** Every door that names a seat goes through here, so the whole party is covered the same way. */
async function stampWithParty(
  db: DbExecutor,
  shopId: string,
  bookingId: string,
  now: Date,
  saidAt: Date = now,
  stampedPeople?: string[],
  actorPersonId?: string,
): Promise<RunningLateOutcome> {
  const own = await stamp(db, shopId, bookingId, now, saidAt, actorPersonId);
  if (own.status !== "marked") return own;
  const party = await db
    .select({ id: bookings.id, personId: bookings.personId })
    .from(bookings)
    .innerJoin(partyLead, leadMayActForParty(shopId, bookingId, partyLead))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.partyLeadBookingId, bookingId),
        eq(bookings.status, "booked"),
      ),
    );
  for (const seat of party) {
    const stamped = await stamp(db, shopId, seat.id, now, saidAt, actorPersonId);
    if (stamped.status === "marked") stampedPeople?.push(seat.personId);
  }
  return own;
}

/** The window is a SQL bound and checked again by `canSayRunningLate`. */
function openSeatsWhere(now: Date) {
  return and(
    eq(bookings.status, "booked"),
    not(seatCheckedIn),
    eq(tripsWithDeleted.status, "scheduled"),
    sailsNearWhere(now),
  );
}

function sailsNearWhere(now: Date) {
  return and(
    // `hasSailed`: the scheduled time plus the buffer.
    gt(tripsWithDeleted.startsAt, new Date(now.getTime() - DEPARTURE_BUFFER_MS)),
    lte(tripsWithDeleted.startsAt, new Date(now.getTime() + RUNNING_LATE_LEAD_MS)),
  );
}

/** A `LATE` reply: the soonest open seat, never an ambiguity refusal. With an earlier `saidAt`, the soonest seat of that moment, so one closed since is not passed over for the next boat. It only adds a line to a list; the caller pings the crew (`pingWhenMarked`) once it is saved. */
export async function markPersonRunningLate(
  db: DbExecutor,
  input: { shopId: string; personId: string; now: Date; saidAt?: Date },
): Promise<RunningLateOutcome> {
  const [next] = await db
    .select({ bookingId: bookings.id })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(tripsWithDeleted.shopId, input.shopId),
        eq(bookings.personId, input.personId),
        input.saidAt ? sailsNearWhere(input.saidAt) : openSeatsWhere(input.now),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id))
    .limit(1);
  if (!next) return { status: "closed" };
  return stampWithParty(db, input.shopId, next.bookingId, input.now, input.saidAt);
}

/**
 * A `LATE` text. With a shop sender, that shop's soonest open seat only; on the shared sender, the soonest
 * open seat under exactly that E.164 number in any real shop, plus that departure's other seats under it. It
 * gates nothing, and the answer goes only to the phone that texted.
 */
export async function markPhoneRunningLate(
  db: AppDb,
  input: { phone: string; now: Date; shopId?: string | null },
): Promise<RunningLateOutcome> {
  const [next] = await db
    .select({ bookingId: bookings.id, shopId: bookings.shopId, tripId: bookings.tripId })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(shops, eq(shops.id, bookings.shopId))
    .where(
      and(
        eq(tripsWithDeleted.shopId, bookings.shopId),
        eq(people.shopId, bookings.shopId),
        eq(people.phone, input.phone),
        isNull(people.anonymizedAt),
        input.shopId ? eq(bookings.shopId, input.shopId) : eq(shops.isDemo, false),
        openSeatsWhere(input.now),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id))
    .limit(1);
  if (!next) return { status: "closed" };
  const outcome = await stampWithParty(db, next.shopId, next.bookingId, input.now);
  // A parent texts once for the family: same shop, departure and digits.
  const family = await db
    .select({ bookingId: bookings.id })
    .from(bookings)
    .innerJoin(people, eq(people.id, bookings.personId))
    .where(
      and(
        eq(bookings.shopId, next.shopId),
        eq(bookings.tripId, next.tripId),
        eq(bookings.status, "booked"),
        eq(people.shopId, next.shopId),
        eq(people.phone, input.phone),
        isNull(people.anonymizedAt),
        ne(bookings.id, next.bookingId),
      ),
    );
  for (const seat of family) await stamp(db, next.shopId, seat.bookingId, input.now);
  return pingWhenMarked(db, next.shopId, outcome);
}

export type MessageSeat = {
  bookingId: string;
  tripId: string;
  title: string;
  startsAt: Date;
  runningLateAt: Date | null;
};

type SeatRow = MessageSeat & {
  personId: string;
  tripStatus: string;
  bookingStatus: string;
  checkedIn: boolean;
};

async function openSeatsOf(
  db: AppDb,
  shopId: string,
  personIds: readonly string[],
  now: Date,
): Promise<SeatRow[]> {
  if (personIds.length === 0) return [];
  return db
    .select({
      personId: bookings.personId,
      bookingId: bookings.id,
      bookingStatus: bookings.status,
      checkedIn: seatCheckedIn,
      runningLateAt: bookings.runningLateAt,
      tripId: tripsWithDeleted.id,
      tripStatus: tripsWithDeleted.status,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(tripsWithDeleted.shopId, shopId),
        inArray(bookings.personId, [...new Set(personIds)]),
        openSeatsWhere(now),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(bookings.id));
}

/**
 * Seats open now and already inside the running-late window when the message was written, so last
 * Tuesday's words never land on Saturday's boat.
 */
function seatsForMessage(seats: readonly SeatRow[], personId: string, receivedAt: Date) {
  return seats.filter(
    (seat) =>
      seat.personId === personId &&
      canSayRunningLate({
        bookingStatus: seat.bookingStatus,
        checkedIn: seat.checkedIn,
        tripStatus: seat.tripStatus,
        startsAt: seat.startsAt,
        now: receivedAt,
      }),
  );
}

/** A message naming its booking is about that seat; others read the sender's open seats. Absent when none. */
export async function messageSeats(
  db: AppDb,
  shopId: string,
  messages: readonly {
    id: string;
    personId: string | null;
    receivedAt: Date;
    bookingId?: string | null;
  }[],
  now: Date,
): Promise<Map<string, MessageSeat[]>> {
  const found = new Map<string, MessageSeat[]>();
  const named = messages.filter((message): message is typeof message & { bookingId: string } =>
    Boolean(message.bookingId),
  );
  if (named.length > 0) {
    const rows = await db
      .select({
        bookingId: bookings.id,
        runningLateAt: bookings.runningLateAt,
        tripId: tripsWithDeleted.id,
        title: tripsWithDeleted.title,
        startsAt: tripsWithDeleted.startsAt,
      })
      .from(bookings)
      .innerJoin(
        includingDeleted(tripsWithDeleted),
        and(eq(tripsWithDeleted.id, bookings.tripId), eq(tripsWithDeleted.shopId, shopId)),
      )
      .where(
        and(
          eq(bookings.shopId, shopId),
          inArray(bookings.id, [...new Set(named.map((message) => message.bookingId))]),
        ),
      );
    const byBooking = new Map(rows.map((row) => [row.bookingId, row]));
    for (const message of named) {
      const seat = byBooking.get(message.bookingId);
      if (seat) found.set(message.id, [seat]);
    }
  }
  const attributed = messages.filter(
    (message): message is { id: string; personId: string; receivedAt: Date } =>
      message.personId !== null && !message.bookingId,
  );
  const seats = await openSeatsOf(
    db,
    shopId,
    attributed.map((message) => message.personId),
    now,
  );
  for (const message of attributed) {
    const candidates = seatsForMessage(seats, message.personId, message.receivedAt);
    if (candidates.length > 0) {
      found.set(
        message.id,
        candidates.map(({ bookingId, tripId, title, startsAt, runningLateAt }) => ({
          bookingId,
          tripId,
          title,
          startsAt,
          runningLateAt,
        })),
      );
    }
  }
  return found;
}

/**
 * A staffer marks it from a sentence (never read as a command, ADR 20260909-reply-keywords). The booking id
 * is re-derived from the stored message and refused when not a candidate. A fresh mark files a line naming
 * the staffer per stamped seat, in the same transaction; a repeat files nothing.
 */
export async function markMessageRunningLate(
  db: AppDb,
  input: {
    shopId: string;
    personId: string;
    bookingId: string;
    receivedAt: Date;
    now: Date;
    actorPersonId: string;
  },
): Promise<RunningLateOutcome> {
  const seats = await openSeatsOf(db, input.shopId, [input.personId], input.now);
  const seat = seatsForMessage(seats, input.personId, input.receivedAt).find(
    (candidate) => candidate.bookingId === input.bookingId,
  );
  if (!seat) return { status: "closed" };
  // A mark with no line would read as the diver's own tap.
  return db.transaction(async (tx) => {
    const partyPeople: string[] = [];
    const outcome = await stampWithParty(
      tx,
      input.shopId,
      seat.bookingId,
      input.now,
      input.receivedAt,
      partyPeople,
      input.actorPersonId,
    );
    if (outcome.status === "marked") {
      for (const personId of new Set([input.personId, ...partyPeople])) {
        await recordDiverActivity(tx, {
          shopId: input.shopId,
          personId,
          actorPersonId: input.actorPersonId,
          code: "running_late_from_message",
        });
      }
    }
    return outcome;
  });
}
