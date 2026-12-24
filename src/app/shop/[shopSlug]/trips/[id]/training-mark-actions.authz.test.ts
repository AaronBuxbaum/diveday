import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { loadActiveStaffRoles } from "@/db/accounts/authz";
import { trips } from "@/db/schema";
import { staffDefs } from "@/db/seed/cast";
import { can } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, signInAsPerson } from "@/test/harness";
import { ensureUserAccount } from "@/test/rows";
import { seededStaffPersonId } from "@/test/staff-session";
import * as trainingMarkActions from "./training-mark-actions";

const ctx = fileScopedShopContext();

async function staffAndWhetherTheyMayConfigure() {
  const staff = [];
  for (const { local } of staffDefs) {
    const email = `${local}@demo.invalid`;
    const personId = await seededStaffPersonId(ctx.db, ctx.shop.id, email);
    await ensureUserAccount(ctx.db, personId, { email });
    const roles = await loadActiveStaffRoles(ctx.db, ctx.shop.id, personId);
    staff.push({ email, roles, mayConfigure: roles !== null && can(roles, "configureTrips") });
  }
  return staff;
}

async function charterId(): Promise<string> {
  const [trip] = await ctx.db
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.shopId, ctx.shop.id), isNull(trips.courseId)))
    .orderBy(trips.startsAt, trips.id)
    .limit(1);
  if (!trip) throw new Error("the seed has no charter");
  return trip.id;
}

async function landingFor(email: string, run: (tripId: string) => Promise<unknown>) {
  const { db, shop } = ctx;
  const personId = await seededStaffPersonId(db, shop.id, email);
  await signInAsPerson(personId);
  const tripId = await charterId();
  return { tripId, to: await redirectedTo(() => run(tripId)) };
}

const ACTIONS = {
  clearTrainingDiveAction: trainingMarkActions.clearTrainingDiveAction,
  markTrainingDiveAction: trainingMarkActions.markTrainingDiveAction,
};

describe("who may mark or clear a training dive", () => {
  it("files every export under the trip-configuration gate", async () => {
    expect(Object.keys(trainingMarkActions).sort()).toEqual(Object.keys(ACTIONS));
    const STAFF = await staffAndWhetherTheyMayConfigure();
    const refusedRoles = STAFF.filter((staffer) => !staffer.mayConfigure).flatMap(
      (staffer) => staffer.roles ?? [],
    );
    expect(refusedRoles).toEqual(expect.arrayContaining(["divemaster", "captain"]));
    expect(STAFF.filter((staffer) => staffer.mayConfigure).length).toBeGreaterThanOrEqual(2);
    const refused = `?notice=not-authorized`;
    for (const [name, action] of Object.entries(ACTIONS)) {
      const run = (tripId: string) => action(tripId, new FormData());
      const letIn: Array<[string, boolean]> = [];
      for (const { email } of STAFF) {
        const { tripId, to } = await landingFor(email, run);
        expect([name, email, to.startsWith(`/shop/${ctx.shop.slug}/trips/${tripId}`)]).toEqual([
          name,
          email,
          true,
        ]);
        letIn.push([email, !to.endsWith(refused)]);
      }
      expect([name, letIn]).toEqual([name, STAFF.map((s) => [s.email, s.mayConfigure])]);
    }
  });
});
