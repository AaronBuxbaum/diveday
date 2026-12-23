import { and, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { recordCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { lockCrewSchedule } from "@/db/crew-and-boats/crew-schedule-lock";
import { crewWithScheduledShifts } from "@/db/crew-and-boats/crew-shift-scheduling";
import { people, personRoles, tripAssignments } from "@/db/schema";
import { CREWING_ROLES } from "@/lib/accounts/authz";
import { reviewManifestChange } from "@/lib/boarding/manifest-change-review";
import { countInWaterCrew, type TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { crewBusyElsewhere } from "./trips-crew-clashes";

/**
 * **A repeating trip's standing crew, seated on a date the horizon roll just
 * made** (`trip_series_crew`, ADR 20260810-open-ended-recurring-trips).
 * Called inside the roll's transaction, on a departure
 * that has no crew yet.
 *
 * Why, at length: `docs/engineering/code-notes/db-trips-trips-crew.md`, "seatStandingCrew".
 */
export async function seatStandingCrew(
  tx: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    courseSession: boolean;
    days: readonly { startsAt: Date; endsAt: Date }[];
    crew: readonly { personId: string; tripRole: TripCrewRole | null }[];
    now?: Date;
  },
): Promise<string[]> {
  if (input.crew.length === 0) return [];
  const roleRows = await tx
    .select({ personId: personRoles.personId, role: personRoles.role })
    .from(personRoles)
    .innerJoin(people, eq(people.id, personRoles.personId))
    .where(
      and(
        eq(people.shopId, input.shopId),
        inArray(
          personRoles.personId,
          input.crew.map((member) => member.personId),
        ),
        inArray(personRoles.role, [...CREWING_ROLES]),
      ),
    );
  const shopRoles = new Map<string, string[]>();
  for (const row of roleRows) {
    shopRoles.set(row.personId, [...(shopRoles.get(row.personId) ?? []), row.role]);
  }
  const staff = input.crew.filter((member) => shopRoles.has(member.personId));
  // Crew writers' own lock, so a crew edit committing beside this roll is
  // read by the overlap check below.
  await lockCrewSchedule(tx, input.shopId, "crew");
  const busy = await crewBusyElsewhere(
    tx,
    input.shopId,
    input.tripId,
    staff.map((member) => member.personId),
    input.days,
  );
  const onShift = await crewWithScheduledShifts(
    tx,
    input.shopId,
    input.days,
    staff.map((member) => member.personId),
  );
  const seated = staff.filter(
    (member) => !busy.has(member.personId) && onShift.has(member.personId),
  );
  if (seated.length === 0) return [];
  if (input.courseSession) {
    const proposedCrew = seated.map((member) => ({
      tripRole: member.tripRole,
      shopRoles: shopRoles.get(member.personId) ?? [],
    }));
    if (
      reviewManifestChange({ courseRequiresInstructor: true, proposedCrew }).blocking ||
      countInWaterCrew(proposedCrew).instructorCount === 0
    ) {
      return [];
    }
  }
  await tx.insert(tripAssignments).values(
    seated.map((member) => ({
      shopId: input.shopId,
      tripId: input.tripId,
      personId: member.personId,
      tripRole: member.tripRole,
    })),
  );
  await recordCrewNotices(
    tx,
    seated.map((member) => ({
      shopId: input.shopId,
      tripId: input.tripId,
      personId: member.personId,
      change: "assigned" as const,
      actorPersonId: null,
    })),
    input.now,
  );
  return seated.map((member) => member.personId);
}
