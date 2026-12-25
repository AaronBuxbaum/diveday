import { and, eq, ne, or } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  type TripAssignmentRole,
  type tripsWithDeleted,
} from "@/db/schema";
import { CAPTAIN_NAME } from "./cast";
import { shopCrew } from "./crew-rows";
import type { SeedTripsContext } from "./trips";

type TripRow = typeof tripsWithDeleted.$inferSelect;

/**
 * Who holds each crew role, last-wins over an unordered select, so only safe for
 * a role exactly one person holds. The captain is asked for by name, because the
 * relief instructor holds that role too.
 */
async function crewIdsByRole(db: DbExecutor, shopId: string): Promise<Map<string, string>> {
  return new Map(
    (
      await db
        .select({ id: peopleWithRemoved.id, role: personRoles.role })
        .from(includingRemoved(peopleWithRemoved))
        .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
        .where(
          and(
            eq(peopleWithRemoved.shopId, shopId),
            or(ne(personRoles.role, "captain"), eq(peopleWithRemoved.fullName, CAPTAIN_NAME)),
          ),
        )
    ).map((row) => [row.role, row.id]),
  );
}

type CrewRow = { tripId: string; personId: string; tripRole: TripAssignmentRole | null };
/**
 * The job each person is doing on this sailing, not just who is aboard
 * (DOM-M3, ADR 20260803-per-trip-crew-role). Deliberately *varied*: a seed
 * where every `trip_role` simply repeats that person's own shop-wide role
 * demonstrates nothing about what the column changed, and — worse — leaves
 * the `null` path, which is the state 100% of production rows are in,
 * unexercised by any seeded row.
 *
 * So the demo shop carries, on purpose:
 *
 * - a charter where the **divemaster is driving** (`captain`) and the captain
 *   is on the lines (`crew`): the DOM-M3 case itself. Keiko is still a
 *   divemaster and still aboard; she is not supervising anybody in the water,
 *   so she is not an in-water certified assistant on that sailing.
 * - a charter with **no roles at all**: exactly what every row written before
 *   the column existed looks like, counted by shop-wide inference, unchanged.
 * - a course session with a **captain** aboard. Before this the seeded course
 *   session had exactly one person on it — a boat with nobody driving it.
 * - a course session where the **divemaster is rostered as its instructor**:
 *   the roster is a scheduling document and cannot mint a credential, so she
 *   still counts as a certified assistant and the session's real instructor
 *   is still the one carrying it.
 * - a course session where an **instructor is rostered as its divemaster**
 *  the last (shop role × trip role) combination
 *   with no visible example, and the one direction that is a genuine, common
 *   *downgrade* rather than a roster over-claim — the shop's second
 *   instructor assisting somebody else's class. `inWaterCrewRole` counts her
 *   as a certified assistant, not an instructor, which is what
 *   `crew-roles.test.ts` asserts abstractly and nothing showed concretely.
 *   This needs two instructors on the shop; before Talia there was one, and
 *   rostering him as an assistant would have left the class unstaffed.
 *
 * None of this moves a seeded ratio downward: a captain and a deckhand were
 * already worth nothing to it, the divemaster-as-instructor still counts as
 * the assistant she is qualified to be, and the instructor-as-divemaster adds
 * an assistant to a session that already has its instructor.
 */
// Every course session needs an instructor before it can take a booking. The
// charters get a captain and a divemaster, because a boat with an empty crew
// list is the one thing no dive shop has ever had.
// Last-wins over an unordered select, so this is only safe for a role exactly
// one person holds. `instructor` is no longer one of those (DOM-M7) — which is
// why both instructors are resolved by name in `seedDemoSchedule` and passed
// in, and why nothing below reads `crewByRole.get("instructor")`.
export async function crewTrips(
  db: DbExecutor,
  shopId: string,
  tripRows: readonly TripRow[],
  ctx: SeedTripsContext,
) {
  const crewByRole = await crewIdsByRole(db, shopId);
  const crew: BoatCrew = {
    captainId: crewByRole.get("captain"),
    divemasterId: crewByRole.get("divemaster"),
    // The second pair of eyes in the water. Six divers per supervisor is the
    // shop's default target, and the demo boats carry eight or nine, so with the
    // divemaster alone every charter opened Today and the Crew view on "Under
    // target".
    assistantId: crewByRole.get("assistant_instructor"),
  };
  let charterIndex = 0;
  await shopCrew(db, shopId).values(
    tripRows.flatMap((trip) =>
      trip.courseId ? courseCrew(trip, crew, ctx) : charterCrew(trip, crew, charterIndex++),
    ),
  );
  return crew;
}

type BoatCrew = Record<"captainId" | "divemasterId" | "assistantId", string | undefined>;

function courseCrew(
  trip: TripRow,
  { captainId, divemasterId }: BoatCrew,
  {
    instructor,
    reliefInstructor,
    discoverCourse,
    openWaterCourse,
    courseIdByTitle,
  }: SeedTripsContext,
): CrewRow[] {
  // The one session the relief instructor assists on. A specialty course rather
  // than an entry-level one on purpose: a second instructor spending the day as
  // somebody else's assistant is what a small shop's specialty day looks like,
  // and it keeps the Discover Scuba and Open Water sessions — the two a demo
  // visitor is most likely to open — showing exactly what they showed before.
  const reliefAssistedCourseId = courseIdByTitle.get("Nitrox Diver");
  return [
    {
      tripId: trip.id,
      personId: instructor.id,
      tripRole: "instructor" as const,
    },
    ...(captainId && trip.courseId === discoverCourse.id
      ? [{ tripId: trip.id, personId: captainId, tripRole: "captain" as const }]
      : []),
    ...(divemasterId && openWaterCourse && trip.courseId === openWaterCourse.id
      ? [
          {
            tripId: trip.id,
            personId: divemasterId,
            tripRole: "instructor" as const,
          },
        ]
      : []),
    ...(reliefAssistedCourseId && trip.courseId === reliefAssistedCourseId
      ? [
          {
            tripId: trip.id,
            personId: reliefInstructor.id,
            tripRole: "divemaster" as const,
          },
        ]
      : []),
  ];
}

const DOM_M3_CHARTER = 3;

function charterCrew(
  trip: TripRow,
  { captainId, divemasterId, assistantId }: BoatCrew,
  nth: number,
): CrewRow[] {
  // nth 3 (the Christ of the Abyss reef day, a week out): the divemaster is
  // driving. nth 1: nobody has said. Everyone else, today's reef boat
  // first: the ordinary roster, each doing the job they hold. The DOM-M3
  // case used to be today's reef boat itself, so the demo day opened on
  // "No divemaster" for the shop's headline departure.
  const captainRole: TripAssignmentRole | null =
    nth === DOM_M3_CHARTER ? "crew" : nth === 1 ? null : "captain";
  const divemasterRole: TripAssignmentRole | null =
    nth === DOM_M3_CHARTER ? "captain" : nth === 1 ? null : "divemaster";
  return [
    ...(captainId
      ? [{ tripId: trip.id, personId: captainId, tripRole: captainRole } satisfies CrewRow]
      : []),
    ...(divemasterId
      ? [
          {
            tripId: trip.id,
            personId: divemasterId,
            tripRole: divemasterRole,
          } satisfies CrewRow,
        ]
      : []),
    // Not on the DOM-M3 charter, whose point is that nobody aboard is
    // supervising in the water.
    ...(assistantId && nth !== DOM_M3_CHARTER
      ? [
          {
            tripId: trip.id,
            personId: assistantId,
            tripRole: nth === 1 ? null : ("divemaster" as const),
          } satisfies CrewRow,
        ]
      : []),
  ];
}
