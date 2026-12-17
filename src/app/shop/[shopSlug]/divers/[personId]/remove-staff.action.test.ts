import { and, eq, gt } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import {
  peopleWithRemoved,
  personRoles,
  tripAssignments,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

/** **Removing someone who also works here**. */

vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));

import { signInAsPerson } from "@/test/harness";
import { deletePersonAction } from "./record-actions";

async function dualRolePerson() {
  const { db, shop } = ctx;
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  await signInAsPerson(owner);
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Ines Dual-Role", email: "ines.dual@example.invalid" })
    .returning({ id: peopleWithRemoved.id });
  if (!person) throw new Error("insert failed");
  await db.insert(personRoles).values([
    { personId: person.id, role: "diver" },
    { personId: person.id, role: "divemaster" },
  ]);
  return person.id;
}

async function anUpcomingTrip() {
  const [trip] = await ctx.db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, ctx.shop.id),
        eq(trips.status, "scheduled"),
        gt(trips.startsAt, nowDate()),
      ),
    )
    .limit(1);
  if (!trip) throw new Error("seeded shop has no upcoming trip");
  return trip.id;
}

async function isRemoved(personId: string) {
  const [row] = await ctx.db
    .select({ deletedAt: peopleWithRemoved.deletedAt })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.id, personId));
  return row?.deletedAt != null;
}

describe("removing a person who also holds a staff role", () => {
  it("refuses while they are crew on a departure still ahead", async () => {
    const personId = await dualRolePerson();
    await ctx.db
      .insert(tripAssignments)
      .values({ shopId: ctx.shop.id, tripId: await anUpcomingTrip(), personId });

    const to = await redirectedTo(() => deletePersonAction(personId, new FormData()));

    expect(to).toContain("notice=remove-crew-upcoming");
    expect(await isRemoved(personId)).toBe(false);
  });

  it("refuses while a boat they crew is out: sailed, not yet home", async () => {
    // A removed person fails every roll-call writer's live-staff check, so
    // the crew left aboard could no longer be counted back in.
    const personId = await dualRolePerson();
    const tripId = await anUpcomingTrip();
    const now = nowDate().getTime();
    await ctx.db
      .update(tripsWithDeleted)
      .set({ startsAt: new Date(now - 2 * HOUR_MS), endsAt: new Date(now + 2 * HOUR_MS) })
      .where(eq(tripsWithDeleted.id, tripId));
    await ctx.db.insert(tripAssignments).values({ shopId: ctx.shop.id, tripId, personId });

    const to = await redirectedTo(() => deletePersonAction(personId, new FormData()));

    expect(to).toContain("notice=remove-crew-upcoming");
    expect(await isRemoved(personId)).toBe(false);
  });

  it("proceeds when the only boat they crewed is long home", async () => {
    const personId = await dualRolePerson();
    const tripId = await anUpcomingTrip();
    const now = nowDate().getTime();
    await ctx.db
      .update(tripsWithDeleted)
      .set({ startsAt: new Date(now - 30 * HOUR_MS), endsAt: new Date(now - 26 * HOUR_MS) })
      .where(eq(tripsWithDeleted.id, tripId));
    await ctx.db.insert(tripAssignments).values({ shopId: ctx.shop.id, tripId, personId });

    const to = await redirectedTo(() => deletePersonAction(personId, new FormData()));

    expect(to).toContain("notice=deleted");
    expect(await isRemoved(personId)).toBe(true);
  });

  it("proceeds when they crew nothing ahead", async () => {
    const personId = await dualRolePerson();

    const to = await redirectedTo(() => deletePersonAction(personId, new FormData()));

    expect(to).toContain("notice=deleted");
    expect(await isRemoved(personId)).toBe(true);
  });
});
