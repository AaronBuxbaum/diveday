import { and, eq, inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { people, personRoles, staffCredentials } from "@/db/schema";
import { type Role, SHOP_OWNER, STAFF_ROLES } from "@/lib/accounts/authz";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

const RATING_ON_FILE: Partial<
  Record<
    Role,
    "captains_licence" | "instructor_rating" | "assistant_instructor_rating" | "divemaster_rating"
  >
> = {
  captain: "captains_licence",
  instructor: "instructor_rating",
  assistant_instructor: "assistant_instructor_rating",
  divemaster: "divemaster_rating",
};

/** Fictional, current evidence for the demo cast; real shops supply their own records. */
export async function seedSafeCrew(db: DbExecutor, shopId: string) {
  const staff = await db
    .select({ personId: people.id, role: personRoles.role })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(and(eq(people.shopId, shopId), inArray(personRoles.role, [...STAFF_ROLES])));
  const now = nowDate();
  const day = calendarDateInTimezone(now, "UTC");
  const issuedAt = shiftCalendarDate(day, -365);
  const renewsAt = shiftCalendarDate(day, 730);
  const reviewer = staff.find((row) => row.role === SHOP_OWNER)?.personId ?? staff[0]?.personId;
  if (!reviewer) return;
  const kindsByPerson = new Map<string, Set<typeof staffCredentials.$inferInsert.kind>>();
  for (const row of staff) {
    const kinds =
      kindsByPerson.get(row.personId) ??
      new Set(["first_aid_cpr", "oxygen_provider", "liability_insurance"] as const);
    const rating = RATING_ON_FILE[row.role];
    if (rating) kinds.add(rating);
    kindsByPerson.set(row.personId, kinds);
  }
  const names = {
    first_aid_cpr: "Emergency First Response Primary and Secondary Care",
    oxygen_provider: "DAN Emergency Oxygen for Scuba Diving Injuries",
    liability_insurance: "Professional diving liability insurance",
    captains_licence: "USCG Master 50 GRT Near Coastal",
    instructor_rating: "PADI Open Water Scuba Instructor",
    divemaster_rating: "PADI Divemaster",
    assistant_instructor_rating: "PADI Assistant Instructor",
    other: "Crew credential",
  };
  for (const [personId, kinds] of kindsByPerson) {
    await db
      .insert(staffCredentials)
      .values(
        [...kinds].map((kind) => ({
          shopId,
          personId,
          kind,
          name: names[kind],
          identifier: `DEMO-${personId}-${kind}`,
          issuedAt,
          renewsAt,
          status: "verified" as const,
          reviewedAt: now,
          reviewedByPersonId: reviewer,
          reviewNote: "Fictional demo credential; no real credential or policy is represented.",
        })),
      )
      .onConflictDoNothing();
  }
}
