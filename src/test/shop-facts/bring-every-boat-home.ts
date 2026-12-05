import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, ne } from "drizzle-orm";
import { z } from "zod";
import { oldestMarkFirst } from "@/db/boarding/roll-call-order";
import {
  crewMarks,
  markBookingId,
  markCrewPersonId,
  seatMarks,
} from "@/db/boarding/roll-call-subject";
import type { AppDb } from "@/db/client";
import {
  bookings,
  diveSites,
  executedDives,
  gearItems,
  gearReservations,
  people,
  rentalFitProfiles,
  rollCallEvents,
  tripAssignments,
  tripDives,
  trips,
} from "@/db/schema/index";
import { bringDemoBoatsAtSeaHome } from "@/db/seed/boat-at-sea";
import { type SeedRollCallEvidenceInput, seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { listStaff, liveTrip, seatNotCancelled } from "@/db/trips/trips";
import { recordTripStage } from "@/features/trips/trip-stages";
import { rollCallCheckpoints } from "@/lib/boarding/roll-call";
import { tripReservationWindow } from "@/lib/gear/gear";
import { SIZED_RENTAL_FIT_COLUMN, sizedRentalKindOfGearKind } from "@/lib/gear/rentals";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";
import { FactRefused } from "./refusal";

/** Every seeded departure gets the same length here — the shape is the point, not the duration. */
const DEPARTURE_MS = 2 * HOUR_MS;
/** Gap between one boat tying up and the next one sailing. */
const TURNAROUND_MS = 30 * 60 * 1000;
/**
 * How far behind `now` the last boat ties up. Two hours clears the standing
 * one-hour late-arrival buffer with an hour to spare, so the state this fact
 * produces cannot become flaky by sitting near the boundary it is about.
 */
const SETTLED_MARGIN_MS = 2 * HOUR_MS;
/**
 * How far behind `now` the last boat ties up under `last: "just-in"`: **inside**
 * the standing one-hour late-arrival buffer, which isolates early settlement by a crew tap
 * on Home (issue #1480). Five minutes rather than fifty-five so the
 * state cannot become flaky by sitting near the boundary it is about.
 */
const JUST_IN_MARGIN_MS = 5 * 60 * 1000;

/** One departure this fact moved, with what closing its count needs to know. */
type MovedDeparture = {
  id: string;
  plannedDives: number;
  startsAt: Date;
  endsAt: Date;
};

/** The latest state a subject holds at a checkpoint; `undefined` is awaiting. */
type LatestState = "boarded" | "not_boarded" | undefined;

/**
 * Puts the seeded demo shop into its **evening**: every departure of the shop
 * day already home, which is the one state the closing block renders in.
 *
 * ## Why this is a fact and not seed data, and not the clock
 *
 * The evening is the shop home's own state once every departure of the day has
 * settled (ADR 20260827-clearwater-surface-language, decision 4). The seeded
 * demo day is deliberately mid-morning — a boat home, a boat out, a night dive
 * ahead — because that is the shape the *morning* reading needs, and it is the
 * shape almost every other spec asserts against. Both readings are real, and
 * one seed cannot be both.
 *
 * The clock cannot answer it either: `DIVEDAY_CLOCK` is a single process-wide
 * value shared by the server, the seed and the browser (`e2e/servers.ts`), so
 * moving it to an evening instant moves it for every test in the worker.
 *
 * So the departures move instead. Each of today's is laid out back to back,
 * two hours long, with the last one tying up {@link SETTLED_MARGIN_MS} before
 * `now` — inside the shop's own calendar day throughout, because a trip pushed
 * out of it stops being today's departure at all and the spine would go quiet
 * rather than settle.
 *
 * ## `heads: "closed"` — the evening after the counting
 *
 * Two evenings are real and the difference between them is the whole point of
 * the closing block, so this fact seeds both rather than picking one.
 *
 * Without the parameter the boats are simply home: they tied up, and nobody
 * has been counted back off them yet. That is the ordinary evening a shop
 * meets when it opens the home at six, and it is what `today-evening` has
 * always photographed.
 *
 * With `heads: "closed"` every open count on those departures is closed, which
 * is the state the day is *finished* in — and the only one the spine spends
 * its single coral element on (`spine.allHome`, ADR 20260901-diveday-reimagined
 * decision 1). `assembleEveningClose` will not say it on arithmetic: every
 * station's status has to be `all_home`, because "10 out, 10 back" over a boat
 * nobody counted is a claim the shop's own records do not support. So the only
 * way to photograph that moment is to do the counting.
 *
 * ## `last: "just-in"` — the evening a boat has only just tied up
 *
 * The last departure ties up {@link JUST_IN_MARGIN_MS} before `now` instead,
 * so the clock still calls it out (`hasReturned`) while every earlier boat has
 * settled. This isolates the crew's own tap on **Home** settling the station early (issue #1480).
 * Every other moved departure gets an explicit Home record; moving its schedule
 * cannot override a crew stage that still says the boat is out.
 *
 * **This is a fixture, and the day it makes is not reachable through the
 * product.** It inserts into `roll_call_events` directly, so it walks past the
 * gate `recordRollCall` puts on a `boarded` at the dock — the shared readiness
 * service has to prove the diver ready at the moment staff board them, and the
 * seeded day deliberately contains divers who are not (an unconfirmed identity
 * on the night charter, the blocked seats the *morning* reading exists to
 * show). A shop could not close this day by tapping; the picture is of the
 * state, not of a path to it. Said here because the alternative is a reader
 * inferring that the gate is optional.
 *
 * Safe to mutate freely because of the fleet's topology (`e2e/servers.ts`):
 * each Playwright worker has its own `next start` server on its own port
 * backed by its own in-memory PGlite database, and `e2e/fixtures.ts` resets
 * that database before every test. Written only through the test door
 * (`/api/test/shop`), which resolves the shop itself and refuses one that is
 * not `isDemo`.
 */
export const eveningArgs = z
  .object({ heads: z.literal("closed").optional(), last: z.literal("just-in").optional() })
  .strict();

export async function bringEveryBoatHome(
  db: AppDb,
  shop: { id: string; timezone: string },
  args: z.output<typeof eveningArgs>,
  now: Date,
) {
  const bounds = shopDayBounds(now, shop.timezone);
  const today = await db
    .select({ id: trips.id, plannedDives: trips.plannedDives })
    .from(trips)
    .where(
      and(
        liveTrip(),
        eq(trips.shopId, shop.id),
        eq(trips.status, "scheduled"),
        gte(trips.startsAt, bounds.from),
        lt(trips.startsAt, bounds.to),
      ),
    )
    .orderBy(asc(trips.startsAt));

  // Latest first, so the last boat of the day is the one that ties up closest
  // to `now` and the earlier ones stack backwards from it.
  const lastEnd = now.getTime() - (args.last === "just-in" ? JUST_IN_MARGIN_MS : SETTLED_MARGIN_MS);
  const moved: MovedDeparture[] = [];
  for (const [index, trip] of [...today].reverse().entries()) {
    const endsAt = new Date(lastEnd - index * (DEPARTURE_MS + TURNAROUND_MS));
    const startsAt = new Date(endsAt.getTime() - DEPARTURE_MS);
    if (startsAt < bounds.from) break;
    // diveday:allow-flat-revision: an e2e fixture rewinding the demo day inside
    // a per-worker test database, where no calendar is subscribed — unlike
    // src/db/demo/demo-refresh.ts, which nudges the live demo shop and does bump.
    await db.update(trips).set({ startsAt, endsAt }).where(eq(trips.id, trip.id));
    moved.push({ id: trip.id, plannedDives: trip.plannedDives, startsAt, endsAt });
  }
  moved.reverse();

  // The boat at sea was moved with the rest, her dive 2 count still open as
  // the seed left it. Every boat of this evening is home, so she comes home
  // the way the nightly refresh brings her: the last pair and their guide
  // counted back, dive 2 in the log (visual triage of PR #2918, item 1a).
  // One she was too early in the day to be moved is still out, and is left so.
  await bringDemoBoatsAtSeaHome(db, now);

  // Two evening facts the closing surfaces can only draw if the day contains
  // them (ADR 20260904-reef-all-the-way-down, slice 16h). Both are ordinary
  // states of a finished day rather than failures, so they belong here and not
  // in a trouble fact; both no-op when the demo day has no
  // room for them, because a fixture that throws is worse than a capture that
  // is short one row.
  const fitAdjusted = await returnOneUnitFitAdjusted(db, shop.id, shop.timezone, moved);
  const planChanged = await moveOneDiveOffPlan(db, shop.id, moved);

  const close = args.heads === "closed" ? await closeHeadCounts(db, shop.id, moved) : null;
  // A day that cannot be honestly closed is a refusal, not a partial success.
  // The caller is a visual spec, and the alternative to a 409 naming the trip
  // and the checkpoint is a picture that is quietly of the wrong state.
  if (close && !close.ok) {
    const { ok: _ok, reason, ...detail } = close;
    throw new FactRefused(reason, 409, detail);
  }

  // Moving the schedule cannot turn an existing Underway tap into Home.
  // This fact promises boats at the dock; record that separately from counts.
  // The just-in boat deliberately keeps its word until the test taps Home.
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("evening fixture needs a staff member");
  for (const trip of moved) {
    if (args.last === "just-in" && trip.id === moved.at(-1)?.id) continue;
    const result = await recordTripStage(db, {
      shopId: shop.id,
      tripId: trip.id,
      stage: "home",
      recordedByPersonId: staff.person.id,
      recordedAt: now,
    });
    if (!result.ok) throw new Error(`evening Home refused: ${result.reason}`);
  }

  return {
    moved: moved.length,
    // Events written, not counts closed — `null` when nobody asked for any,
    // which is a different fact from having tried and written none.
    eventsWritten: close ? close.eventsWritten : null,
    fitAdjusted,
    planChanged,
    departures: moved.map((trip) => ({
      id: trip.id,
      startsAt: trip.startsAt.toISOString(),
      endsAt: trip.endsAt.toISOString(),
    })),
  };
}

/**
 * What closing the day's counts did, or the reason the day cannot be closed.
 *
 * A refusal rather than a best effort: this fact's whole job is to produce one
 * exact state, and a caller that gets `ok: true` over a day still holding an
 * open alarm would photograph the wrong picture and never know.
 */
type CloseOutcome =
  | { ok: true; eventsWritten: number }
  | { ok: false; reason: "alarm_standing"; tripId: string; checkpoint: string; subject: string };

/**
 * Close every open head count on the departures just moved, the way a crew
 * does: by appending results to the trail, never by contradicting it.
 *
 * ## The one rule
 *
 * **Never write over a recorded answer.** Everything below is that rule met by
 * a different shape of evidence, and it is worth stating as the rule because
 * the fact does happily invent a `boarded` for a booking nobody answered for
 * — which on the demo shop is most of the roster.
 *
 * A **no-show** — `not_boarded` at the dock with nothing after it — is a
 * recorded answer, so it stands. It is not an open count: it is a closed one
 * whose answer was "they never came", and `inAfterDivePopulation`
 * (`src/features/day/today/today-reader.ts`) leaves those bookings out of every after-dive scan, so
 * nothing is waiting on them. A diver marked not-boarded at the dock who
 * nevertheless carries a later result is a different person entirely — they
 * joined at the second site — and they *are* in that population, so they are
 * counted like anybody else. The predicate here is the same one, deliberately.
 *
 * A **missing diver or missing crew member** — a standing `not_boarded` at an
 * after-dive checkpoint — makes this fact **refuse**. That row is the loudest
 * thing in the product: a human looked at the water and said a body did not
 * come back. Resolving it in a loop is exactly the shape the real surface
 * refuses to offer — asserting aboard over a stated "not back aboard" needs a
 * confirming second tap naming the person, on a separate control, so that a
 * wet thumb on a rolling boat cannot turn that row green by bouncing. A
 * fixture whose job is a clean day says "this day is not clean" rather than
 * cleaning it, and a test that fails with the trip and the checkpoint in the
 * message is worth more than a picture that was quietly wrong.
 *
 * ## Who gets counted
 *
 * Divers are every non-cancelled booking. **Crew are the trip's assigned
 * crew** — `trip_assignments` — and not merely whoever already has a crew
 * result on it. That distinction was the bug in the first version of this: no
 * seed in the repository writes a crew mark (`roll_call_events`, `subject_kind = 'crew'`), so "whoever has
 * a result" was empty on every departure, no crew rows were written, and the
 * day reached `allHome` on the shop home while every one of its manifests
 * still read `crew_awaiting`. `rollCallCompleteness` (`src/lib/boarding/manifests.ts`)
 * counts the *assigned* crew and says why: a checkpoint satisfied without them
 * "hands back exactly the silent pass this whole check exists to remove". The
 * people most reliably still in the water at the end of a day are the crew.
 */
async function closeHeadCounts(
  db: AppDb,
  shopId: string,
  departures: readonly MovedDeparture[],
): Promise<CloseOutcome> {
  if (departures.length === 0) return { ok: true, eventsWritten: 0 };
  const tripIds = departures.map((trip) => trip.id);

  // Any of the shop's staff: this is a seeded record of who did the counting,
  // and `recorded_by_person_id` is a display field on the manifest rather than
  // anything a head count is derived from.
  const [staff] = await listStaff(db, shopId);
  if (!staff) return { ok: true, eventsWritten: 0 };
  const recordedByPersonId = staff.person.id;

  const [roster, crewRoster, events, crewEvents] = await Promise.all([
    db
      .select({ tripId: bookings.tripId, bookingId: bookings.id })
      .from(bookings)
      .where(and(eq(bookings.shopId, shopId), inArray(bookings.tripId, tripIds), seatNotCancelled)),
    // Tenancy through `trips`: `trip_assignments` carries no `shop_id` of its
    // own (CR-007), so the trip id alone must never reach a roster.
    db
      .select({ tripId: tripAssignments.tripId, personId: tripAssignments.personId })
      .from(tripAssignments)
      .innerJoin(trips, eq(trips.id, tripAssignments.tripId))
      .where(and(liveTrip(), eq(trips.shopId, shopId), inArray(tripAssignments.tripId, tripIds))),
    db
      .select({
        bookingId: markBookingId(),
        checkpoint: rollCallEvents.checkpoint,
        status: rollCallEvents.status,
        occurredAt: rollCallEvents.occurredAt,
      })
      .from(rollCallEvents)
      .where(
        and(
          eq(rollCallEvents.shopId, shopId),
          seatMarks(),
          inArray(rollCallEvents.tripId, tripIds),
        ),
      )
      // Oldest first, so the last row read per subject and checkpoint is the
      // one that stands — the same order every reader of this trail uses.
      .orderBy(...oldestMarkFirst()),
    db
      .select({
        tripId: rollCallEvents.tripId,
        personId: markCrewPersonId(),
        checkpoint: rollCallEvents.checkpoint,
        status: rollCallEvents.status,
        occurredAt: rollCallEvents.occurredAt,
      })
      .from(rollCallEvents)
      .where(
        and(
          eq(rollCallEvents.shopId, shopId),
          crewMarks(),
          inArray(rollCallEvents.tripId, tripIds),
        ),
      )
      .orderBy(...oldestMarkFirst()),
  ]);

  const latestByBooking = new Map<string, (typeof events)[number]>();
  for (const event of events) latestByBooking.set(`${event.bookingId}\0${event.checkpoint}`, event);
  const latestByCrew = new Map<string, (typeof crewEvents)[number]>();
  for (const event of crewEvents) {
    latestByCrew.set(`${event.tripId}\0${event.personId}\0${event.checkpoint}`, event);
  }

  const byTrip = <T extends { tripId: string }, K>(rows: readonly T[], pick: (row: T) => K) => {
    const map = new Map<string, K[]>();
    for (const row of rows) {
      const list = map.get(row.tripId) ?? [];
      list.push(pick(row));
      map.set(row.tripId, list);
    }
    return map;
  };
  const rosterByTrip = byTrip(roster, (row) => row.bookingId);
  const crewByTrip = byTrip(crewRoster, (row) => row.personId);

  const diverRows: SeedRollCallEvidenceInput[] = [];
  const crewRows: SeedRollCallEvidenceInput[] = [];

  for (const trip of departures) {
    const checkpoints = rollCallCheckpoints(trip.plannedDives);
    // Spread across the departure's own window rather than a fixed spacing, so
    // every result lands between the lines cast off and the boat tying up
    // however many dives the trip planned.
    const step = (trip.endsAt.getTime() - trip.startsAt.getTime()) / checkpoints.length;

    /**
     * What to write at each checkpoint for one subject: `null` to leave the
     * subject alone, or an alarm that stops the whole fact. `standing` reads
     * the result that currently holds at a checkpoint.
     */
    const results = (
      subject: string,
      standing: (checkpoint: string) => LatestState,
    ): { checkpoint: string; occurredAt: Date }[] | null | CloseOutcome => {
      // A recorded no-show is an answer, not an open count — but only while it
      // is their *whole* answer. `inAfterDivePopulation`, in one line.
      const afterDive = checkpoints.slice(1);
      const joinedLater = afterDive.some((checkpoint) => standing(checkpoint) !== undefined);
      if (standing("departure") === "not_boarded" && !joinedLater) return null;
      const writes: { checkpoint: string; occurredAt: Date }[] = [];
      for (const [index, checkpoint] of checkpoints.entries()) {
        const current = standing(checkpoint);
        // Already boarded here: nothing to close.
        if (current === "boarded") continue;
        if (current === "not_boarded") {
          // Only an after-dive checkpoint can reach here — a dock `not_boarded`
          // returned above unless the subject joined later, and a subject who
          // joined later was never off the boat at the dock in the sense this
          // refusal is about.
          if (index === 0) continue;
          return { ok: false, reason: "alarm_standing", tripId: trip.id, checkpoint, subject };
        }
        writes.push({ checkpoint, occurredAt: new Date(trip.startsAt.getTime() + index * step) });
      }
      return writes;
    };

    for (const bookingId of rosterByTrip.get(trip.id) ?? []) {
      const standing = (checkpoint: string): LatestState => {
        const event = latestByBooking.get(`${bookingId}\0${checkpoint}`);
        return !event || event.status === "cleared" ? undefined : event.status;
      };
      const outcome = results(bookingId, standing);
      if (outcome !== null && !Array.isArray(outcome)) return outcome;
      for (const write of outcome ?? []) {
        const held = latestByBooking.get(`${bookingId}\0${write.checkpoint}`);
        diverRows.push({
          shopId,
          tripId: trip.id,
          bookingId,
          recordedByPersonId,
          status: "boarded",
          checkpoint: write.checkpoint,
          source: "live",
          // Never behind the result it supersedes: ordering is by
          // `occurred_at` first, and `seq` only breaks a tie.
          occurredAt: heldLater(write.occurredAt, held?.occurredAt),
        });
      }
    }

    for (const personId of crewByTrip.get(trip.id) ?? []) {
      const standing = (checkpoint: string): LatestState => {
        const event = latestByCrew.get(`${trip.id}\0${personId}\0${checkpoint}`);
        return !event || event.status === "cleared" ? undefined : event.status;
      };
      const outcome = results(personId, standing);
      if (outcome !== null && !Array.isArray(outcome)) return outcome;
      for (const write of outcome ?? []) {
        const held = latestByCrew.get(`${trip.id}\0${personId}\0${write.checkpoint}`);
        crewRows.push({
          shopId,
          tripId: trip.id,
          subjectKind: "crew",
          crewPersonId: personId,
          recordedByPersonId,
          status: "boarded",
          checkpoint: write.checkpoint,
          source: "live",
          occurredAt: heldLater(write.occurredAt, held?.occurredAt),
        });
      }
    }
  }

  if (diverRows.length > 0) await seedRollCallEvidence(db, diverRows, { observesPrevious: true });
  if (crewRows.length > 0) await seedRollCallEvidence(db, crewRows, { observesPrevious: true });
  return { ok: true, eventsWritten: diverRows.length + crewRows.length };
}

/**
 * **One unit that came home in a size the diver's fit does not record** (issue
 * #1174, delight report D14) — the evening's rental-fit leftover, made
 * photographable.
 *
 * It writes the reservation as well as the return, because the demo's own
 * reservations sit on an upcoming wreck trip: a unit coming back today from a
 * boat that has not sailed would be a fixture telling a lie in order to draw a
 * picture. This one goes out with a diver on a departure that *did* sail today
 * and comes back at the counter, which is the day the row is about.
 *
 * **Never seeded into the demo shop itself.** A demo permanently asking about
 * a size somebody swapped is a worse demo, the same reasoning
 * `src/db/seed/front-desk.ts` writes at the row it deliberately seeds
 * `succeeded`.
 */
async function returnOneUnitFitAdjusted(
  db: AppDb,
  shopId: string,
  timeZone: string,
  departures: readonly MovedDeparture[],
): Promise<{ reservationId: string; size: string } | null> {
  const trip = departures.at(-1);
  if (!trip) return null;
  const [seat] = await db
    .select({ bookingId: bookings.id, personId: bookings.personId })
    .from(bookings)
    .innerJoin(people, eq(people.id, bookings.personId))
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, trip.id), seatNotCancelled))
    // The first seat by the diver's name: without an order this is whichever
    // row the heap returns first, which a fresh re-seed and a replayed reset
    // (`src/features/demo/demo-reset-snapshot.ts`) lay out differently, so the evening
    // captures named two different divers for the same question. A name, not
    // `created_at`: under the frozen clock every seat shares one instant.
    .orderBy(asc(people.fullName), asc(bookings.id))
    .limit(1);
  if (!seat) return null;

  // Gear is opt-in by presence (ADR 20260815-minimal-gear-register): a shop
  // with no fleet produces nothing here and no surface changes.
  const units = await db
    .select({ id: gearItems.id, kind: gearItems.kind, size: gearItems.size })
    .from(gearItems)
    .where(
      and(eq(gearItems.shopId, shopId), isNull(gearItems.deletedAt), isNotNull(gearItems.size)),
    )
    .orderBy(asc(gearItems.label));
  const [fit] = await db
    .select()
    .from(rentalFitProfiles)
    .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, seat.personId)))
    .limit(1);
  const swapped = units.find((unit) => {
    const kind = sizedRentalKindOfGearKind(unit.kind);
    if (!kind || !unit.size) return false;
    return (fit?.[SIZED_RENTAL_FIT_COLUMN[kind]]?.trim() || null) !== unit.size.trim();
  });
  if (!swapped?.size) return null;

  const window = tripReservationWindow(trip, timeZone);
  const now = nowDate();
  const [reservation] = await db
    .insert(gearReservations)
    .values({
      shopId,
      gearItemId: swapped.id,
      bookingId: seat.bookingId,
      reservedFrom: window.from,
      reservedUntil: window.until,
      checkedOutAt: trip.startsAt,
      returnedAt: now,
      // The desk's own answer at the counter, which is what makes this a
      // staff-confirmed outcome rather than a guess (D14's boundary).
      returnOutcome: "fit_adjusted",
    })
    .returning({ id: gearReservations.id });
  return reservation ? { reservationId: reservation.id, size: swapped.size } : null;
}

/**
 * **One dive that did not go to the plan** (issue #1184, delight report D24) —
 * the settled station's plan-change clause, made photographable.
 *
 * No reason code is written, deliberately: a crew that moved the boat and said
 * nothing about why has a record saying the site changed, and the clause has
 * to read correctly in that ordinary case too.
 */
async function moveOneDiveOffPlan(
  db: AppDb,
  shopId: string,
  departures: readonly MovedDeparture[],
): Promise<{ tripId: string; diveNumber: number } | null> {
  const trip = departures.at(-1);
  if (!trip) return null;
  const [planned] = await db
    .select({ diveNumber: tripDives.diveNumber, diveSiteId: tripDives.diveSiteId })
    .from(tripDives)
    .where(and(eq(tripDives.tripId, trip.id), isNotNull(tripDives.diveSiteId)))
    .orderBy(asc(tripDives.diveNumber))
    .limit(1);
  if (!planned?.diveSiteId) return null;
  const [elsewhere] = await db
    .select({ id: diveSites.id })
    .from(diveSites)
    .where(
      and(
        eq(diveSites.shopId, shopId),
        isNull(diveSites.deletedAt),
        ne(diveSites.id, planned.diveSiteId),
      ),
    )
    .orderBy(asc(diveSites.name))
    .limit(1);
  if (!elsewhere) return null;

  const existing = await db
    .select({ id: executedDives.id })
    .from(executedDives)
    .where(
      and(
        eq(executedDives.shopId, shopId),
        eq(executedDives.tripId, trip.id),
        eq(executedDives.diveNumber, planned.diveNumber),
      ),
    )
    .limit(1);
  if (existing.length > 0) {
    await db
      .update(executedDives)
      .set({ actualSiteId: elsewhere.id, deletedAt: null })
      .where(eq(executedDives.id, existing[0].id));
  } else {
    await db.insert(executedDives).values({
      shopId,
      tripId: trip.id,
      diveNumber: planned.diveNumber,
      actualSiteId: elsewhere.id,
    });
  }
  return { tripId: trip.id, diveNumber: planned.diveNumber };
}

/** The later of a computed instant and the one it has to supersede. */
function heldLater(computed: Date, held: Date | undefined): Date {
  return held && held.getTime() > computed.getTime() ? held : computed;
}
