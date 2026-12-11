import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { boats, bookings, courses, tripAssignments, tripsWithDeleted } from "@/db/schema";
import { createTrip, setTripCrew } from "@/db/trips/trips";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import { fileScopedShopContext } from "@/test/db";
import { walkEveryState } from "@/test/model-walk";
import { seededStaffPersonId } from "@/test/staff-session";
import { cancelBooking, createBooking } from "./bookings";

const ctx = fileScopedShopContext();

const DEPARTURE_PLACES = 5;
const PASSENGER_CERTIFICATE = 4;
const HULL_TOTAL_PEOPLE = 6;
const INTRO_STUDENTS_PER_INSTRUCTOR = 2;

const GUESTS: readonly { fullName: string; type: ParticipantType }[] = [
  { fullName: "Hull Student One", type: "diver" },
  { fullName: "Hull Student Two", type: "diver" },
  { fullName: "Hull Student Three", type: "diver" },
  { fullName: "Hull Snorkeler", type: "snorkeler" },
];
const CREW = [
  { email: "marcus@demo.invalid", instructor: true },
  { email: "talia@demo.invalid", instructor: true },
  { email: "sal@demo.invalid", instructor: false },
] as const;

type State = { seats: readonly boolean[]; crew: readonly boolean[] };
type Step = { kind: "book" | "cancel"; guest: number } | { kind: "crew"; member: number };
type Real = readonly (string | null)[];
type World = { shopId: string; tripId: string; crewIds: readonly string[] };

const heldGuests = (state: State) => GUESTS.filter((_, guest) => state.seats[guest]);
const crewAboard = (state: State) => state.crew.filter(Boolean).length;
const instructorsAboard = (state: State) =>
  CREW.filter((member, at) => member.instructor && state.crew[at]).length;
const sellablePlaces = (state: State) =>
  Math.min(DEPARTURE_PLACES, PASSENGER_CERTIFICATE, HULL_TOTAL_PEOPLE - crewAboard(state));
const studentPlaces = (state: State) => INTRO_STUDENTS_PER_INSTRUCTOR * instructorsAboard(state);

function seatRefusal(
  state: State,
  type: ParticipantType,
): "trip_full" | "course_ratio_full" | null {
  const held = heldGuests(state);
  if (held.length >= sellablePlaces(state)) return "trip_full";
  const students = held.filter((guest) => guest.type === "diver").length;
  return type === "diver" && students >= studentPlaces(state) ? "course_ratio_full" : null;
}

function enabledSteps(state: State): Step[] {
  return [
    ...state.seats.map((held, guest): Step => ({ kind: held ? "cancel" : "book", guest })),
    ...state.crew.map((_, member): Step => ({ kind: "crew", member })),
  ];
}

function modelStep(state: State, step: Step): { accepted: boolean; state: State } {
  if (step.kind === "crew") {
    const crew = state.crew.map((on, member) => (member === step.member ? !on : on));
    const next = { ...state, crew };
    return instructorsAboard(next) === 0
      ? { accepted: false, state }
      : { accepted: true, state: next };
  }
  const put = (held: boolean): State => ({
    ...state,
    seats: state.seats.map((old, guest) => (guest === step.guest ? held : old)),
  });
  if (step.kind === "cancel") return { accepted: true, state: put(false) };
  const type = GUESTS[step.guest]?.type ?? "diver";
  return seatRefusal(state, type)
    ? { accepted: false, state }
    : { accepted: true, state: put(true) };
}

async function realStep(
  db: AppDb,
  world: World,
  state: State,
  ids: Real,
  step: Step,
): Promise<{ accepted: boolean; ids: Real }> {
  if (step.kind === "crew") {
    const crew = world.crewIds.filter((_, member) =>
      member === step.member ? !state.crew[member] : state.crew[member],
    );
    return { accepted: await setTripCrew(db, world.shopId, world.tripId, crew), ids };
  }
  const guest = GUESTS[step.guest];
  if (!guest) throw new Error(`no guest ${step.guest}`);
  if (step.kind === "book") {
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: world.shopId,
      tripId: world.tripId,
      fullName: guest.fullName,
      email: `${guest.fullName.toLowerCase().replaceAll(" ", "-")}@example.com`,
      participantType: guest.type,
    });
    if (!outcome.ok) {
      expect(outcome.reason).toBe(seatRefusal(state, guest.type));
      return { accepted: false, ids };
    }
    return {
      accepted: true,
      ids: ids.map((id, at) => (at === step.guest ? outcome.bookingId : id)),
    };
  }
  const bookingId = ids[step.guest];
  if (!bookingId) throw new Error("cancel needs a seat the guest already has");
  return { accepted: (await cancelBooking(db, world.shopId, bookingId)).ok, ids };
}

async function realState(db: AppDb, world: World, ids: Real): Promise<State> {
  const known = ids.filter((id): id is string => id !== null);
  const rows =
    known.length === 0
      ? []
      : await db
          .select({ id: bookings.id, status: bookings.status })
          .from(bookings)
          .where(inArray(bookings.id, known));
  const assigned = await db
    .select({ personId: tripAssignments.personId })
    .from(tripAssignments)
    .where(eq(tripAssignments.tripId, world.tripId));
  return {
    seats: ids.map((id) => rows.some((row) => row.id === id && row.status === "booked")),
    crew: world.crewIds.map((id) => assigned.some((row) => row.personId === id)),
  };
}

async function walkTheCourseHull() {
  const { db, shop } = ctx;
  const [course] = await db
    .select({ id: courses.id })
    .from(courses)
    .where(and(eq(courses.shopId, shop.id), eq(courses.title, "Discover Scuba Diving")));
  if (!course) throw new Error("Discover Scuba Diving course missing");
  const [boat] = await db
    .insert(boats)
    .values({
      shopId: shop.id,
      name: "Course model hull",
      capacity: HULL_TOTAL_PEOPLE,
      certifiedPassengers: PASSENGER_CERTIFICATE,
      certifiedTotalPersons: HULL_TOTAL_PEOPLE,
    })
    .returning({ id: boats.id });
  if (!boat) throw new Error("course model hull not created");
  const trip = await createTrip(db, {
    shopId: shop.id,
    courseId: course.id,
    title: "Course model departure",
    startsAt: new Date("2031-09-02T12:00:00Z"),
    endsAt: new Date("2031-09-02T16:00:00Z"),
    capacity: DEPARTURE_PLACES,
  });
  if (!trip) throw new Error("course model departure not created");
  await db
    .update(tripsWithDeleted)
    .set({ boatId: boat.id, capacity: DEPARTURE_PLACES, snorkelerPriceCents: 0 })
    .where(eq(tripsWithDeleted.id, trip.id));
  const crewIds = await Promise.all(
    CREW.map((member) => seededStaffPersonId(db, shop.id, member.email)),
  );
  const [leadInstructor] = crewIds;
  if (!leadInstructor || !(await setTripCrew(db, shop.id, trip.id, [leadInstructor]))) {
    throw new Error("the lead instructor was not rostered");
  }
  const world: World = { shopId: shop.id, tripId: trip.id, crewIds };
  const start: State = {
    seats: GUESTS.map(() => false),
    crew: CREW.map((_, member) => member === 0),
  };
  let overThePlaces = 0;
  let overTheRatio = 0;
  const walked = await walkEveryState<State, Step, Real>({
    db,
    start,
    startReal: GUESTS.map(() => null),
    steps: enabledSteps,
    check: (state) => {
      const held = heldGuests(state);
      expect(held.length, JSON.stringify(state)).toBeLessThanOrEqual(PASSENGER_CERTIFICATE);
      if (held.length > sellablePlaces(state)) overThePlaces += 1;
      if (held.filter((guest) => guest.type === "diver").length > studentPlaces(state)) {
        overTheRatio += 1;
      }
    },
    take: async (inside, { state, real: ids }, step) => {
      const expected = modelStep(state, step);
      const real = await realStep(inside, world, state, ids, step);
      const trail = JSON.stringify({ state, step });
      expect(real.accepted, trail).toBe(expected.accepted);
      expect(await realState(inside, world, real.ids), trail).toEqual(expected.state);
      return { accepted: expected.accepted, state: expected.state, real: real.ids };
    },
  });
  return { ...walked, overThePlaces, overTheRatio };
}

describe("a course session on a hull, crew counted both ways, in every reachable state", () => {
  it("grants no seat past the places the crew leave or a student past the instructors' ratio, while a crew change may leave either over", async () => {
    const walked = await walkTheCourseHull();

    expect(walked.overThePlaces).toBeGreaterThan(0);
    expect(walked.overTheRatio).toBeGreaterThan(0);
    expect(walked).toMatchInlineSnapshot(`
      {
        "overThePlaces": 1,
        "overTheRatio": 8,
        "refused": 92,
        "states": 96,
        "steps": 672,
      }
    `);
  }, 120_000);
});
