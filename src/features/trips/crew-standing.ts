import type { ratingCredentialsByPerson } from "@/db/accounts/staff-credentials";
import type { getTripCrewAssignments, getTripWithBooked, listStaff } from "@/db/trips/trips";
import { shopCrewTarget } from "@/features/crew-and-boats/crew-schedule";
import {
  divemasterRatioGap,
  inWaterDivemasterCount,
} from "@/features/crew-and-boats/divemaster-ratio";
import {
  countBothClaims,
  lapsedRungs,
  lastDayOfDeparture,
  narrowedByLapse,
  rungLostToUnverified,
  unverifiedRungs,
} from "@/lib/crew-and-boats/crew-roles";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { courseCrewGap, courseSession } from "@/lib/training/course-ratios";

type Trip = NonNullable<Awaited<ReturnType<typeof getTripWithBooked>>>;

/** Whether the crew rostered on a departure is enough for the divers on it, and who counts. */
export function crewStanding({
  trip,
  shop,
  staff,
  crewAssignments,
  credentials,
}: {
  trip: Pick<Trip, "startsAt" | "endsAt" | "course" | "diveMode" | "bookedDivers" | "selfGuided">;
  shop: { timezone: string } & Parameters<typeof shopCrewTarget>[0];
  staff: Awaited<ReturnType<typeof listStaff>>;
  crewAssignments: readonly Pick<
    Awaited<ReturnType<typeof getTripCrewAssignments>>[number],
    "personId" | "tripRole"
  >[];
  credentials: Awaited<ReturnType<typeof ratingCredentialsByPerson>>;
}) {
  const tripRoleByPerson = new Map(
    crewAssignments.map((entry) => [entry.personId, entry.tripRole] as const),
  );
  const assignedCrew = staff.filter((entry) => tripRoleByPerson.has(entry.person.id));
  // Who counts as an instructor or an in-water certified assistant is
  // `countInWaterCrew` (src/lib/crew-and-boats/crew-roles.ts) — one definition shared with the
  // booking gate, the staffing window, and Today, so a divemaster rostered as
  // this trip's captain stops buying two students' worth of capacity here too
  // (DOM-M3).
  //
  // This page states the supervision claim, so it reads each rostered
  // professional's recorded ratings against the departure's last shop-local
  // day, as Today and the staffing week do. The booking gate on
  // this same trip does not: it sells on the roster's claim (H-20260825-staff-credentials-renewal-clock).
  const divesOn = lastDayOfDeparture(trip.endsAt, shop.timezone);
  const firstCrewDay = calendarDateInTimezone(trip.startsAt, shop.timezone);
  const crewMembers = assignedCrew.map((entry) => ({
    person: entry.person,
    tripRole: tripRoleByPerson.get(entry.person.id) ?? null,
    shopRoles: entry.roles,
    lapsedRungs: lapsedRungs(credentials.get(entry.person.id) ?? [], divesOn, firstCrewDay),
    unverifiedRungs: unverifiedRungs(credentials.get(entry.person.id) ?? [], firstCrewDay),
  }));
  const { supervision: inWaterCrew, roster: rosterInWaterCrew } = countBothClaims(crewMembers);
  // Who a lapse took down a rung, so the Crew panel can say why a list that
  // names an instructor still reads as short.
  const lapsedCrew = crewMembers
    .filter(narrowedByLapse)
    .map((member) => ({ personId: member.person.id, fullName: member.person.fullName }));
  const unverifiedCrew = crewMembers
    .filter((member) => rungLostToUnverified(member) !== null)
    .map((member) => ({ personId: member.person.id, fullName: member.person.fullName }));
  // `courseCrewGap` is the one computation of "does this course session have
  // enough crew", also consumed by the staffing coverage list and the Today
  // queue — `over_ratio` is the visible nudge to fix a ratio-gated session before
  // sailing, never a retroactive block on the bookings already taken.
  // Its students are its divers.
  const crewGap = courseCrewGap({
    course: courseSession(trip.course, trip.diveMode),
    ...inWaterCrew,
    booked: trip.bookedDivers,
  });
  // The shop's own target, measured off the same crew count and reported
  // separately from the two agency gates above — it applies to every departure,
  // course or fun dive, and it refuses nothing.
  const ratioGap = divemasterRatioGap({
    // Divers only (ADR 20261007-participant-types): a snorkeler or a rider is
    // aboard, not supervised underwater.
    divers: trip.bookedDivers,
    divemasterCount: inWaterDivemasterCount(inWaterCrew),
    diversPerDivemaster: shopCrewTarget(shop),
    // A departure the shop has marked self-guided is never short of its own
    // target — the whole point of the mark.
    selfGuided: trip.selfGuided,
  });

  return {
    assignedCrew,
    crew: {
      tripRoleByPerson,
      inWaterCrew,
      rosterInWaterCrew,
      lapsedCrew,
      unverifiedCrew,
      crewGap,
      ratioGap,
    },
  };
}
