import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { requestCrewAssignment } from "@/db/crew-and-boats/crew-requests";
import { personRoles, shops, staffShifts, tripAssignments } from "@/db/schema";
import { createTrip, getTripCrewAssignments, setTripCrew } from "@/db/trips/trips";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, type SeededStaffRole, signInAs } from "@/test/harness";
import { SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { askForCoverAction } from "../actions";
import { decideCrewRequestAction } from "./actions";

const ctx = fileScopedShopContext();
const week = "2031-01-06";

async function rosteredWithARequest() {
  const { db, shop } = ctx;
  const startsAt = new Date(nowMs() + 400 * 24 * HOUR_MS);
  const endsAt = new Date(startsAt.getTime() + 3 * HOUR_MS);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Swap reef",
    startsAt,
    endsAt,
    capacity: 8,
  });
  if (!trip) throw new Error("trip not created");
  const leaving = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
  const joining = await seededStaffPersonId(db, shop.id, "marcus@demo.invalid");
  await db.insert(personRoles).values({ personId: joining, role: "captain" }).onConflictDoNothing();
  expect(await setTripCrew(db, shop.id, trip.id, [leaving])).toBe(true);
  await db.insert(staffShifts).values({ shopId: shop.id, personId: joining, startsAt, endsAt });
  const asked = await requestCrewAssignment(db, {
    shopId: shop.id,
    tripId: trip.id,
    personId: joining,
    actorPersonId: joining,
  });
  if (!asked.ok) throw new Error("request refused");
  const crew = async () =>
    (await getTripCrewAssignments(db, shop.id, trip.id)).map((row) => row.personId);
  return { trip, leaving, joining, requestId: asked.id, crew };
}

function approval(requestId: string, coverPersonId: string) {
  const form = new FormData();
  form.set("requestId", requestId);
  form.set("decision", "approved");
  form.set("coverPersonId", coverPersonId);
  return form;
}

describe("the swap a crew member's Can't make it leads to", () => {
  it("marks only the signed-in person, and an owner's approval swaps them", async () => {
    const { trip, leaving, joining, requestId, crew } = await rosteredWithARequest();
    await signInAs("captain");
    await redirectedTo(() => askForCoverAction({ tripId: trip.id, asked: true }, new FormData()));
    expect(await crew()).toEqual([leaving]);

    await signInAs("owner");
    const landed = await redirectedTo(() =>
      decideCrewRequestAction(week, approval(requestId, leaving)),
    );
    expect(landed).toContain("notice=request-swapped");
    expect(await crew()).toEqual([joining]);
  });

  it.each<SeededStaffRole>(["captain", "divemaster", "instructor"])(
    "refuses a %s who tries to approve the swap",
    async (role) => {
      const { leaving, requestId, crew } = await rosteredWithARequest();
      await signInAs(role);
      const landed = await redirectedTo(() =>
        decideCrewRequestAction(week, approval(requestId, leaving)),
      );
      expect(landed).toContain("notice=not-authorized");
      expect(await crew()).toEqual([leaving]);
    },
  );

  it("tells someone not on the crew that nothing changed", async () => {
    const { trip } = await rosteredWithARequest();
    await signInAs("divemaster");
    const landed = await redirectedTo(() =>
      askForCoverAction({ tripId: trip.id, asked: true }, new FormData()),
    );
    expect(landed).toContain("notice=cover-closed");
    const rows = await ctx.db
      .select({ asked: tripAssignments.coverAskedAt })
      .from(tripAssignments)
      .innerJoin(shops, eq(shops.id, tripAssignments.shopId))
      .where(and(eq(tripAssignments.tripId, trip.id)));
    expect(rows).toEqual([{ asked: null }]);
  });
});
