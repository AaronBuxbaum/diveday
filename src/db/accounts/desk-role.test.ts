import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { canPerson, canPersonActOnKind } from "@/db/accounts/authz";
import { requestCrewAssignment } from "@/db/crew-and-boats/crew-requests";
import { recordCounterOrder, voidCounterOrder } from "@/db/money/orders";
import { people, personRoles } from "@/db/schema";
import {
  changeTripCrewOutcome,
  createTrip,
  getTripCrewAssignments,
  moveTripCrewMember,
  setTripCrew,
} from "@/db/trips/trips";
import { seatStandingCrew } from "@/db/trips/trips-crew-standing";
import { PERMISSIONS, type Role } from "@/lib/accounts/authz";
import { keysOf } from "@/lib/platform/typed-record";
import { fileScopedShopContext } from "@/test/db";
import { insertEach, insertRoles } from "@/test/rows";
import { SEEDED_CAPTAIN_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();

async function refile(personId: string, roles: readonly Role[]) {
  await ctx.db.delete(personRoles).where(eq(personRoles.personId, personId));
  await insertEach(
    roles.map((role) => ({ personId, role })),
    (row) => insertRoles(ctx.db, row.personId, row.role),
  );
}

async function deskHire() {
  const personId = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
  await refile(personId, ["desk"]);
  return personId;
}

async function boat(hour: number) {
  const startsAt = new Date(Date.UTC(2030, 8, 14, hour));
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title: `Boat at ${hour}`,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 3 * 3_600_000),
    capacity: 8,
  });
  if (!trip) throw new Error("trip not created");
  return trip;
}

const crewOf = (tripId: string) => getTripCrewAssignments(ctx.db, ctx.shop.id, tripId);

describe("the front desk role", () => {
  it("holds exactly the counter's permissions, read live", async () => {
    const desk = await deskHire();
    const held = [];
    for (const permission of keysOf(PERMISSIONS)) {
      if (await canPerson(ctx.db, ctx.shop.id, desk, permission)) held.push(permission);
    }
    expect(held.sort()).toEqual([
      "addDiver",
      "manageOrders",
      "printMedicalAlerts",
      "readDiverMedicalForm",
      "readShopAnswers",
    ]);
  });

  it("acts on the counter's Today rows and not the boat's or the office's", async () => {
    const desk = await deskHire();
    const may = (kind: Parameters<typeof canPersonActOnKind>[3]) =>
      canPersonActOnKind(ctx.db, ctx.shop.id, desk, kind);
    for (const kind of ["waiver", "payment", "seat_wanted", "unanswered_messages"] as const) {
      expect([kind, await may(kind)]).toEqual([kind, true]);
    }
    for (const kind of ["medical_review", "crew_clash", "owed_refund", "boat_snag"] as const) {
      expect([kind, await may(kind)]).toEqual([kind, false]);
    }
  });

  it("is refused by every door that puts a person on a boat", async () => {
    const desk = await deskHire();
    const trip = await boat(8);
    expect(
      await changeTripCrewOutcome(ctx.db, ctx.shop.id, trip.id, {
        operation: "assign",
        personId: desk,
      }),
    ).toEqual({ ok: false, refusal: "refused" });
    await setTripCrew(ctx.db, ctx.shop.id, trip.id, [desk]);
    expect(
      await requestCrewAssignment(ctx.db, {
        shopId: ctx.shop.id,
        tripId: trip.id,
        personId: desk,
        actorPersonId: desk,
      }),
    ).toEqual({ ok: false, reason: "not_allowed" });
    await ctx.db.transaction((tx) =>
      seatStandingCrew(tx, {
        shopId: ctx.shop.id,
        tripId: trip.id,
        courseSession: false,
        days: [{ startsAt: trip.startsAt, endsAt: trip.endsAt }],
        crew: [{ personId: desk, tripRole: null }],
      }),
    );
    expect(await crewOf(trip.id)).toEqual([]);
  });

  it("can be taken off a boat it crewed before the change of role, and not moved to another", async () => {
    const captain = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
    const [morning, afternoon] = [await boat(8), await boat(13)];
    const change = (operation: "assign" | "unassign") =>
      changeTripCrewOutcome(ctx.db, ctx.shop.id, morning.id, { operation, personId: captain });
    expect(await change("assign")).toEqual({ ok: true });
    await refile(captain, ["desk"]);
    expect(
      await moveTripCrewMember(ctx.db, ctx.shop.id, {
        personId: captain,
        fromTripId: morning.id,
        toTripId: afternoon.id,
      }),
    ).toEqual({ ok: false, refusal: "refused" });
    expect(await change("unassign")).toEqual({ ok: true });
    expect(await crewOf(morning.id)).toEqual([]);
  });

  it("still crews when it is held beside a boat role", async () => {
    const captain = await seededStaffPersonId(ctx.db, ctx.shop.id, SEEDED_CAPTAIN_EMAIL);
    await refile(captain, ["desk", "captain"]);
    const trip = await boat(8);
    await setTripCrew(ctx.db, ctx.shop.id, trip.id, [captain]);
    expect((await crewOf(trip.id)).map((row) => row.personId)).toEqual([captain]);
  });

  it("takes money at the counter and cannot take a paid order back", async () => {
    const desk = await deskHire();
    const [diver] = await ctx.db
      .select({ id: personRoles.personId })
      .from(personRoles)
      .innerJoin(people, eq(people.id, personRoles.personId))
      .where(and(eq(personRoles.role, "diver"), eq(people.shopId, ctx.shop.id)))
      .limit(1);
    if (!diver) throw new Error("no seeded diver");
    const taken = await recordCounterOrder(ctx.db, {
      shopId: ctx.shop.id,
      personId: diver.id,
      createdByPersonId: desk,
      collection: "cash",
      lineItems: [{ kind: "rental", description: "BCD", quantity: 1, unitAmountCents: 1_500 }],
    });
    if (!taken.ok) throw new Error(`the desk could not take cash: ${taken.reason}`);
    expect(
      await voidCounterOrder(ctx.db, {
        shopId: ctx.shop.id,
        orderId: taken.order.id,
        actorPersonId: desk,
      }),
    ).toEqual({ ok: false, reason: "not_authorized" });
  });
});
