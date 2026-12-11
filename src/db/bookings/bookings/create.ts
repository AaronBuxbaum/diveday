import { and, eq, inArray, isNull } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import { recordSelfDeclaredCards } from "@/db/certifications/self-declared-cards";
import type { AppDb, DbExecutor } from "@/db/client";
import { createPerson, findOrCreatePerson } from "@/db/people/people";
import { recordTripActivity } from "@/db/platform/operations";
import { bookings, type peopleWithRemoved, trips, tripsWithDeleted } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { groupHoldDeadline } from "@/lib/bookings/group-holds";
import { nowDate } from "@/lib/time/clock";
import { MAX_PUBLIC_PARTY_SIZE } from "@/lib/trips/trips";
import {
  bookingOrigin,
  createBookingRecord,
  noEmailPersonRow,
  openPartyTripGate,
  type PendingWalkIn,
} from "./seat-write";
import type {
  BookingAdmissionAdvisory,
  BookingOutcome,
  BookingPartyOutcome,
  BookingRefusal,
  BookingRequest,
} from "./types";

/**
 * The whole "grab a spot" operation in one transaction: trip must be
 * scheduled and in the future, capacity re-checked inside the transaction
 * (the UI's spots-left pill is advisory, this is the enforcement), the diver
 * resolved by identity (a returning diver picked from the shop) or deduped by
 * email (a walk-in), and a cancelled booking re-activates instead of violating
 * the one-booking-per-person constraint.
 */
export async function createBooking(db: AppDb, req: BookingRequest): Promise<BookingOutcome> {
  return db.transaction(async (tx) => {
    const pending: PendingDeclaration[] = [];
    const outcome = await createBookingRecord(tx, req, pending);
    if (outcome.ok) await flushDeclarations(tx, pending);
    return outcome;
  });
}

/** Books every named diver as one all-or-nothing party reservation. */
export async function createBookingParty(
  db: AppDb,
  requests: BookingRequest[],
  options: { holdUntil?: Date } = {},
): Promise<BookingPartyOutcome> {
  if (requests.length === 0) return { ok: false, reason: "trip_unavailable", failedIndex: -1 };
  return db
    .transaction(async (tx) => {
      const created: Array<{
        bookingId: string;
        personId: string;
        personName: string;
        identityUnconfirmed: boolean;
        admissionAdvisory?: BookingAdmissionAdvisory;
      }> = [];
      const pending: PendingDeclaration[] = [];
      // A party is one departure's seats: a seat naming another shop's or
      // another departure is refused, and a group hold (one deadline over one
      // departure) has no member to point at.
      const [lead] = requests;
      const stray = requests.findIndex(
        (request) => request.shopId !== lead?.shopId || request.tripId !== lead?.tripId,
      );
      if (stray >= 0)
        throw new PartyBookingError(
          { ok: false, reason: "trip_unavailable" },
          options.holdUntil ? -1 : stray,
        );
      const gate = await openPartyTripGate(tx, requests);
      for (const [index, request] of requests.entries()) {
        const outcome = await createBookingRecord(tx, request, pending, gate ?? undefined);
        if (!outcome.ok) throw new PartyBookingError(outcome, index);
        // The first seat leads the party; the seats after it are written with
        // its id (`partySeatColumns`).
        if (gate && index === 0) gate.leadBookingId = outcome.bookingId;
        created.push(outcome);
      }
      if (options.holdUntil) {
        const first = requests[0];
        if (
          !first ||
          requests.length < 2 ||
          requests.some(
            (request) =>
              request.actor !== "public" ||
              request.shopId !== first.shopId ||
              request.tripId !== first.tripId,
          )
        )
          throw new PartyBookingError({ ok: false, reason: "trip_unavailable" }, -1);
        const [trip] = await tx
          .select({ startsAt: trips.startsAt })
          .from(trips)
          .where(and(eq(trips.id, first.tripId), eq(trips.shopId, first.shopId)));
        const until = trip ? groupHoldDeadline(nowDate(), trip.startsAt, options.holdUntil) : null;
        if (!until) throw new PartyBookingError({ ok: false, reason: "trip_unavailable" }, -1);
        await tx
          .update(bookings)
          .set({ groupHoldUntil: until, groupHoldExpiredAt: null })
          .where(
            and(
              eq(bookings.shopId, first.shopId),
              inArray(
                bookings.id,
                created.map((seat) => seat.bookingId),
              ),
            ),
          );
      }
      await flushDeclarations(tx, pending);
      return { ok: true as const, bookings: created };
    })
    .catch((error: unknown): BookingPartyOutcome => {
      if (error instanceof PartyBookingError) {
        const refusal = error.refusal;
        return { ...refusal, failedIndex: error.index };
      }
      throw error;
    });
}

/**
 * Why a seat could not be added to a booking from the diver's own page.
 * `lead_unavailable` covers every reason the booking itself cannot lead one
 * (cancelled, held, a party member's own seat, not this shop's), never
 * distinguished to a diver; `party_full` is the public form's own party cap.
 */
export type AddPartySeatOutcome =
  | { ok: true; bookingId: string }
  | { ok: false; reason: "lead_unavailable" | "party_full" }
  | BookingRefusal;

/**
 * **"Add a seat" from `/ready`**: allowed, because it adds a booking rather
 * than changing one. A diver who booked alone and now wants to bring a friend gets
 * a new seat in their party, held under the name they type, with a claim link
 * the organizer's panel then shows (docs ADR 20260804-seat-claim-links), so
 * the friend fills in their own details, waiver and card.
 *
 * **The same gates as booking a seat**, because it is one: the seat goes
 * through `createBookingRecord` as an anonymous public booking, so capacity,
 * the divers-only limit, the course ratio and the trip's admission rule are
 * re-checked inside this transaction exactly as the schedule's form checks
 * them, and a departed or cancelled trip refuses. The party never grows past
 * the public form's own cap. An unpaid seat raises `payment_due`, which the
 * boarding gate already holds, so nothing here can put an unpaid diver aboard.
 *
 * Authorization is the caller's: a verified readiness capability over
 * `leadBookingId`. This only refuses a lead that cannot lead a party — a held
 * seat, a party member's
 * own seat, or a cancelled one.
 *
 * A name-only seat has no address and no "Under 18" input, so it never sets
 * `contactTypedByLeadAt`: only `createBookingParty` does, for a declared minor.
 */
export async function addPartySeat(
  db: AppDb,
  input: { shopId: string; leadBookingId: string; seatName: string },
): Promise<AddPartySeatOutcome> {
  return db.transaction(async (tx): Promise<AddPartySeatOutcome> => {
    const [departure] = await tx
      .select({ tripId: bookings.tripId })
      .from(bookings)
      .where(and(eq(bookings.id, input.leadBookingId), eq(bookings.shopId, input.shopId)))
      .limit(1);
    if (!departure) return { ok: false, reason: "lead_unavailable" };
    // Match capacity/expiry lock order: departure first, then the organizer.
    await tx
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.id, departure.tripId),
          eq(tripsWithDeleted.shopId, input.shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .for("no key update");
    const [lead] = await lockSeatRows(
      tx
        .select({
          id: bookings.id,
          tripId: bookings.tripId,
          personId: bookings.personId,
          status: bookings.status,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
          partyLeadBookingId: bookings.partyLeadBookingId,
          groupHoldUntil: bookings.groupHoldUntil,
        })
        .from(bookings)
        .where(and(eq(bookings.id, input.leadBookingId), eq(bookings.shopId, input.shopId)))
        .limit(1),
    );
    if (
      !lead ||
      lead.status === "cancelled" ||
      lead.identityUnconfirmedAt ||
      lead.partyLeadBookingId
    ) {
      return { ok: false, reason: "lead_unavailable" };
    }
    const members = await tx
      .select({ id: bookings.id, groupHoldUntil: bookings.groupHoldUntil })
      .from(bookings)
      .where(
        and(
          eq(bookings.shopId, input.shopId),
          eq(bookings.partyLeadBookingId, lead.id),
          seatNotCancelled,
        ),
      );
    const deadlines = [lead, ...members].flatMap((seat) =>
      seat.groupHoldUntil ? [seat.groupHoldUntil.getTime()] : [],
    );
    const groupHoldUntil = deadlines.length ? new Date(Math.min(...deadlines)) : null;
    if (groupHoldUntil && groupHoldUntil <= nowDate())
      return { ok: false, reason: "lead_unavailable" };
    if (members.length + 1 >= MAX_PUBLIC_PARTY_SIZE) return { ok: false, reason: "party_full" };
    const pending: PendingDeclaration[] = [];
    const outcome = await createBookingRecord(
      tx,
      {
        actor: "public",
        shopId: input.shopId,
        tripId: lead.tripId,
        fullName: input.seatName,
        participantType: "diver",
      },
      pending,
    );
    if (!outcome.ok) return outcome;
    await tx
      .update(bookings)
      .set({ partyLeadBookingId: lead.id, groupHoldUntil })
      .where(eq(bookings.id, outcome.bookingId));
    await flushDeclarations(tx, pending);
    // The departure's trail says where the booking came from: the lead, from
    // their own trip link, the way the self-cancel line does.
    await recordTripActivity(tx, {
      shopId: input.shopId,
      tripId: lead.tripId,
      actorPersonId: lead.personId,
      subjectPersonId: outcome.personId,
      entry: { code: "seat_added_from_trip_link", diver: input.seatName },
    });
    return { ok: true, bookingId: outcome.bookingId };
  });
}

class PartyBookingError extends Error {
  constructor(
    /** The whole refusal, not just its code — `trip_prerequisite` carries detail. */
    public readonly refusal: BookingRefusal,
    public readonly index: number,
  ) {
    super(refusal.reason);
  }
}

/**
 * Write the walk-in's person row, after every gate has passed so a refused
 * walk-in leaves no orphan behind. `addressless` is a fresh row with no email
 * of its own, which the seat then stamps as the one that made it.
 */
export async function writeWalkIn(
  tx: DbExecutor,
  req: BookingRequest,
  pendingInsert: PendingWalkIn,
): Promise<{
  person: typeof peopleWithRemoved.$inferSelect;
  addressless: boolean;
  deliveryEmail: string | null;
}> {
  if (pendingInsert.email) {
    // Under concurrency this can still resolve to an existing row (a racing
    // insert won); `nameMatches` reflects the row that actually landed, so a
    // simultaneous shared-inbox booking gets its own record, the same as a
    // serial one (`resolveBookingPerson`).
    const resolved = await findOrCreatePerson(tx, {
      shopId: req.shopId,
      fullName: pendingInsert.fullName,
      email: pendingInsert.email,
      phone: pendingInsert.phone,
      origin: bookingOrigin(req),
    });
    if (resolved.nameMatches) {
      return { person: resolved.person, addressless: false, deliveryEmail: null };
    }
  }
  // No email means no `people_shop_email_unique` row to race for (that
  // index is partial — null emails never collide, schema.ts) — a plain
  // insert, same shape as findOrCreatePerson's own insert branch.
  const inserted = await createPerson(tx, await noEmailPersonRow(tx, req, pendingInsert));
  return {
    person: inserted,
    addressless: true,
    deliveryEmail: pendingInsert.deliveryEmail ?? pendingInsert.email,
  };
}

/** One seat's declaration, held until every seat in the submission is settled. */
export type PendingDeclaration = {
  req: BookingRequest;
  personId: string;
  identityUnconfirmed: boolean;
};

/**
 * Write the submission's declarations in one pass, ordered by the id of the
 * `people` row each one locks.
 *
 * **The order is the point, not the batching.** `recordSelfDeclaredCards` opens
 * with `SELECT ... FOR UPDATE` on the person, and a lock taken inside a
 * transaction is held to commit — so a six-member party holds six `people`
 * locks, and used to take them in the order the form posted them. Two parties
 * on *different* trips naming the same two divers in opposite order therefore
 * took the same two locks in opposite order, and Postgres broke the cycle by
 * aborting one with `40P01`. That is not a `PartyBookingError`, so it did not
 * surface as a booking refusal that a caller could word: it escaped the server
 * action as an unhandled error and the diver saw a crash. Two seats, two trips,
 * opposite name order was the whole recipe.
 *
 * Sorting by the **resolved** id is what removes the cycle — not by submitted
 * order, and not by email, because the id is the thing being locked. Any total
 * order would do; this is the one every caller can agree on without
 * coordinating, since it is a property of the row itself.
 *
 * **This is half the fix, and it is the half that does not show up first.**
 * There is a second deadlock underneath it that ordering cannot touch, because
 * it is a lock *upgrade* on a single row: the `bookings` insert above takes
 * `FOR KEY SHARE` on the diver it names, and `recordSelfDeclaredCards` used to
 * ask for `FOR UPDATE` on that same tuple. Two submissions naming one diver
 * each waited for the other's key-share, on one row, with no second lock to
 * reorder. That is fixed where it lives — `self-declared-cards.ts` now takes
 * `FOR NO KEY UPDATE` — and this sort is still needed for the genuine two-row
 * cycle between two parties.
 *
 * **Not a retry loop, deliberately.** Catching `40P01` and trying again hides
 * the cycle instead of removing it, and doubles the write under exactly the
 * contention that provoked it.
 *
 * **Still inside the party transaction, and that is load-bearing.** It is what
 * makes a party refused at member N leave no certification row and no
 * `no_certification_declared_at` stamp for members 0..N-1 — the difference
 * between an anonymous poster paying a committed seat per claim they write onto
 * a stranger's record and paying nothing at all. `bookings.test.ts` pins it
 * ("a party refused at the last member writes no declaration for the first
 * five") so that a later refactor moving this write out of the transaction goes
 * red rather than quiet.
 */
async function flushDeclarations(tx: DbExecutor, pending: PendingDeclaration[]): Promise<void> {
  // Plain codepoint order, never `localeCompare`: the requirement is that every
  // concurrent submission agrees on the sequence, and a collation that depends
  // on the reader's locale is the one thing that could make two of them
  // disagree about the same pair of ids.
  const ordered = [...pending].sort((a, b) =>
    a.personId < b.personId ? -1 : a.personId > b.personId ? 1 : 0,
  );
  // Sequential on purpose: a drizzle transaction is one checked-out client, so
  // a fan-out here would be queued rather than parallel (`check:db-concurrency`).
  for (const entry of ordered) {
    await persistDeclaration(tx, entry.req, entry.personId, entry.identityUnconfirmed);
  }
}

/**
 * Write down what the diver said, now that the seat is actually theirs.
 *
 * **After the gate, never before it.** The declaration is read for the
 * admission decision as a value (`tripAdmissionFor`), so a submission that gets
 * refused persists nothing — which is what stops an anonymous form editing a
 * stranger's certification record simply by failing against it. On a completed
 * booking the claim is worth keeping: it is the number the verify queue works
 * from before the dive date.
 *
 * `recordSelfDeclaredCards` owns the rules from here, and they are unchanged —
 * a real card on file always wins and a claim is dropped rather than written
 * beside it, so this can only ever fill a gap.
 *
 * Skipped when the identity did not match (H-20260724-one-person-per-email): a statement made under a name
 * that disagrees with the row it resolved to is not provably about that person,
 * for the same reason their cards are not read.
 */
async function persistDeclaration(
  tx: DbExecutor,
  req: BookingRequest,
  personId: string,
  identityUnconfirmed: boolean,
): Promise<void> {
  const declared = req.declared;
  if (!declared || identityUnconfirmed) return;
  if (!declared.level && !declared.nitrox && !declared.noCertification) return;
  await recordSelfDeclaredCards(tx, {
    shopId: req.shopId,
    personId,
    level: declared.level ?? undefined,
    agency: declared.agency,
    identifier: declared.identifier,
    nitrox: declared.nitrox,
    // The answer the form was asking for all along. Dropping it here was the
    // "ask a question and discard the answer" failure ADR
    // 20260814-self-declared-cards exists against — and it is the *commonest*
    // answer at a shop selling Discover Scuba, so the silence it left looked
    // exactly like a diver nobody had asked.
    noCertification: declared.noCertification,
  });
}
