import { eq, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { requestCrewAssignment } from "@/db/crew-and-boats/crew-requests";
import { crewAssignmentRequests, staffShifts } from "@/db/schema/index";
import { createTrip, getTripCrewAssignments } from "@/db/trips/trips";
import { mustExist } from "@/lib/platform/must-exist";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, signInAs } from "@/test/harness";
import { SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { decideCrewRequestAction } from "./actions";

const ctx = fileScopedShopContext();

async function askedToCrew(daysOut: number) {
  const { db, shop } = ctx;
  const startsAt = new Date(nowMs() + daysOut * 24 * HOUR_MS);
  const endsAt = new Date(startsAt.getTime() + 3 * HOUR_MS);
  const trip = mustExist(
    await createTrip(db, { shopId: shop.id, title: "Asked reef", startsAt, endsAt, capacity: 8 }),
    "a departure",
  );
  const personId = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  await db.insert(staffShifts).values({ shopId: shop.id, personId, startsAt, endsAt });
  const by = { personId, actorPersonId: personId };
  const asked = await requestCrewAssignment(db, { shopId: shop.id, tripId: trip.id, ...by });
  if (!asked.ok) throw new Error("request refused");
  await signInAs("owner");
  const answer = (decision: "approved" | "declined") => {
    const form = new FormData();
    form.set("requestId", asked.id);
    form.set("decision", decision);
    return redirectedTo(() => decideCrewRequestAction("2031-01-06", form));
  };
  const crew = async () =>
    (await getTripCrewAssignments(db, shop.id, trip.id)).map((row) => row.personId);
  const standing = async () => {
    const [row] = await db
      .select({ decision: crewAssignmentRequests.decision })
      .from(crewAssignmentRequests)
      .where(eq(crewAssignmentRequests.id, asked.id));
    return row?.decision;
  };
  return { personId, answer, crew, standing };
}

it("puts nobody aboard when an old page approves what another desk declined", async () => {
  const { answer, crew, standing } = await askedToCrew(400);
  expect(await answer("declined")).toContain("notice=request-declined");
  expect(await answer("approved")).toContain("notice=request-not-found");
  expect(await crew()).toEqual([]);
  expect(await standing()).toBe("declined");
});

it("does not say declined of a request that stands approved", async () => {
  const { personId, answer, crew } = await askedToCrew(410);
  expect(await answer("approved")).toContain("notice=request-approved");
  expect(await answer("declined")).toContain("notice=request-not-found");
  expect(await crew()).toEqual([personId]);
});

it("leaves the request open when the crew change fails, so it can be approved again", async () => {
  const { db } = ctx;
  const { personId, answer, crew, standing } = await askedToCrew(420);
  await db.execute(
    sql`create function refuse_crew() returns trigger language plpgsql as $$ begin raise exception 'lost the database'; end $$`,
  );
  await db.execute(
    sql`create trigger refuse_crew before insert on trip_assignments for each row execute function refuse_crew()`,
  );
  await expect(answer("approved")).rejects.toThrow();
  expect(await standing()).toBeNull();

  await db.execute(sql`drop function refuse_crew() cascade`);
  expect(await answer("approved")).toContain("notice=request-approved");
  expect(await crew()).toEqual([personId]);
});
