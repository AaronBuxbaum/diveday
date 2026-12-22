import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recordCrewRollCall } from "@/db/boarding/manifests";
import { crewNotices, personRoles } from "@/db/schema";
import {
  changeTripCrew,
  createTrip,
  getTripCrewAssignments,
  listStaff,
  setTripCrew,
  swapTripCrew,
} from "@/db/trips/trips";
import { setCrewCoverAsked } from "@/features/crew-and-boats/crew-cover";
import { crewWeekFor } from "@/features/crew-and-boats/crew-week";
import { getStaffingView } from "@/features/crew-and-boats/staffing";
import { shopClock } from "@/features/day/shop-clock";
import { getTodayWork } from "@/features/day/today";
import { staffTranslator } from "@/i18n/staff-messages";
import type { TripCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { HOUR_MS, nowMs } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";

const ctx = fileScopedShopContext();
const OTHER_SHOP = "22222222-2222-4222-8222-222222222222";

async function boat(startsAt = new Date(nowMs() + 48 * HOUR_MS), title = "Cover reef") {
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 3 * HOUR_MS),
    capacity: 8,
    plannedDives: 1,
  });
  if (!trip) throw new Error("trip not created");
  return trip;
}

async function asking(tripId: string) {
  const crew = await getTripCrewAssignments(ctx.db, ctx.shop.id, tripId);
  return crew.filter((entry) => entry.coverAsked).map((entry) => entry.personId);
}

type Role = (typeof personRoles.$inferInsert)["role"];

async function holdsOnly(personId: string, roles: Role[]) {
  await ctx.db.delete(personRoles).where(eq(personRoles.personId, personId));
  await ctx.db.insert(personRoles).values(roles.map((role) => ({ personId, role })));
}

async function crewed(
  options: { startsAt?: Date; job?: TripCrewRole; raeHolds?: Role[]; kitHolds?: Role[] } = {},
) {
  const { db, shop } = ctx;
  const trip = await boat(options.startsAt);
  const free = (await listStaff(db, shop.id)).filter((entry) => !entry.roles.includes("owner"));
  const crew = [];
  for (const entry of free) {
    if (await changeTripCrew(db, shop.id, trip.id, change("assign", entry.person.id))) {
      crew.push(entry);
    }
  }
  const [rae, kit] = crew;
  if (!rae || !kit) throw new Error("two free staff needed");
  await setTripCrew(db, shop.id, trip.id, [
    { personId: rae.person.id, tripRole: options.job ?? null },
  ]);
  await holdsOnly(rae.person.id, options.raeHolds ?? ["captain"]);
  await holdsOnly(kit.person.id, options.kitHolds ?? ["captain"]);
  const ask = (asked: boolean, now?: Date) =>
    setCrewCoverAsked(db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: rae.person.id,
      asked,
      now,
    });
  const swap = () =>
    swapTripCrew(db, shop.id, {
      tripId: trip.id,
      onPersonId: kit.person.id,
      offPersonId: rae.person.id,
    });
  const aboard = async () =>
    (await getTripCrewAssignments(db, shop.id, trip.id)).map((row) => row.personId);
  return { db, shop, trip, rae: rae.person, kit: kit.person, ask, swap, aboard };
}

function change(operation: "assign" | "unassign", personId: string) {
  return { operation, personId };
}

const window = (trip: { startsAt: Date; endsAt: Date }) =>
  [new Date(trip.startsAt.getTime() - HOUR_MS), new Date(trip.endsAt.getTime() + HOUR_MS)] as const;

describe("a crew member who can't make it", () => {
  it("stays on the crew, and the departure needs cover until they take it back", async () => {
    const { db, shop, trip, rae, ask, aboard } = await crewed();
    const gapOf = async () =>
      (await getStaffingView(db, shop.id, ...window(trip))).gapTrips.find(
        (gap) => gap.tripId === trip.id,
      );
    expect(await gapOf()).toBeUndefined();

    expect(await ask(true)).toBe("saved");
    expect(await aboard()).toEqual([rae.id]);
    expect(await gapOf()).toMatchObject({
      gap: "cover_needed",
      cover: [{ personId: rae.id, fullName: rae.fullName, tripRole: null, shopRoles: ["captain"] }],
    });
    const [from, to] = window(trip);
    const [line] = await crewWeekFor(db, { shopId: shop.id, personId: rae.id, from, to });
    expect(line).toMatchObject({ coverAsked: true, gap: "cover_needed" });

    expect(await ask(false)).toBe("saved");
    expect(await gapOf()).toBeUndefined();
  });

  it("keeps its own word through an owner's edit of the rest of the crew", async () => {
    const { db, shop, trip, rae, kit, ask } = await crewed();
    await ask(true);
    expect(await setTripCrew(db, shop.id, trip.id, [rae.id, kit.id])).toBe(true);
    expect(await asking(trip.id)).toEqual([rae.id]);
  });

  it("puts one row on the owner's Today, opening that day of the crew week", async () => {
    const { db, shop, trip, rae, ask } = await crewed();
    await ask(true);
    const work = await getTodayWork(
      db,
      shop.id,
      shop.slug,
      shopClock(shop),
      undefined,
      staffTranslator("en-US"),
    );
    const rows = work.actions.filter(
      (action) => action.kind === "cover_needed" && action.departure?.tripId === trip.id,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.detail).toBe(`${rae.fullName} can’t make it.`);
    expect(rows[0]?.href).toMatch(new RegExp(`^/shop/${shop.slug}/staffing\\?week=.+&day=.+`));
  });

  it("is refused for a boat they are not on, another shop's, or one that has left", async () => {
    const { db, shop, trip, rae, kit, ask } = await crewed();
    const as = (shopId: string, personId: string) =>
      setCrewCoverAsked(db, { shopId, tripId: trip.id, personId, asked: true });
    expect(await as(shop.id, kit.id)).toBe("not_on_crew");
    expect(await as(OTHER_SHOP, rae.id)).toBe("not_on_crew");
    expect(await ask(true, new Date(trip.endsAt.getTime()))).toBe("departed");
    expect(await asking(trip.id)).toEqual([]);
  });
});

describe("swapTripCrew", () => {
  it("puts one on and takes the other off, and both hear about it", async () => {
    const { db, trip, rae, kit, ask, swap, aboard } = await crewed();
    await ask(true);
    expect(await swap()).toEqual({ ok: true, tookPlace: true });
    expect(await aboard()).toEqual([kit.id]);
    const notices = await db
      .select({ personId: crewNotices.personId, change: crewNotices.change })
      .from(crewNotices)
      .where(eq(crewNotices.tripId, trip.id));
    expect(notices).toEqual(
      expect.arrayContaining([
        { personId: kit.id, change: "assigned" },
        { personId: rae.id, change: "removed" },
      ]),
    );
  });

  it.each<{ job?: TripCrewRole; raeHolds: Role[]; kitHolds: Role[] }>([
    { job: "captain", raeHolds: ["captain"], kitHolds: ["captain"] },
    { job: "divemaster", raeHolds: ["divemaster"], kitHolds: ["instructor"] },
    { job: "crew", raeHolds: ["divemaster"], kitHolds: ["divemaster"] },
  ])("hands over the job of $job to somebody holding $kitHolds", async (options) => {
    const { db, shop, trip, kit, ask, swap } = await crewed(options);
    await ask(true);
    expect(await swap()).toEqual({ ok: true, tookPlace: true });
    expect(await getTripCrewAssignments(db, shop.id, trip.id)).toEqual([
      expect.objectContaining({ personId: kit.id, tripRole: options.job }),
    ]);
  });

  it.each<{ job?: TripCrewRole; raeHolds: Role[]; kitHolds: Role[] }>([
    { job: "captain", raeHolds: ["captain"], kitHolds: ["instructor"] },
    { raeHolds: ["captain"], kitHolds: ["divemaster"] },
    { job: "instructor", raeHolds: ["instructor"], kitHolds: ["divemaster"] },
  ])("adds $kitHolds beside a $raeHolds, who still needs cover", async (options) => {
    const { trip, rae, kit, ask, swap, aboard } = await crewed(options);
    await ask(true);
    expect(await swap()).toEqual({ ok: true, tookPlace: false });
    expect(new Set(await aboard())).toEqual(new Set([rae.id, kit.id]));
    expect(await asking(trip.id)).toEqual([rae.id]);
  });

  it("takes nobody off once they say they can make it after all", async () => {
    const { rae, kit, ask, swap, aboard } = await crewed();
    await ask(true);
    await ask(false);
    expect(await swap()).toEqual({ ok: true, tookPlace: false });
    expect(new Set(await aboard())).toEqual(new Set([rae.id, kit.id]));
  });

  it("changes nobody when the replacement is on another boat at those hours", async () => {
    const { db, shop, trip, rae, kit, ask, swap, aboard } = await crewed();
    const clash = await boat(trip.startsAt, "Same hours");
    expect(await setTripCrew(db, shop.id, clash.id, [kit.id])).toBe(true);
    await ask(true);
    expect(await swap()).toEqual({ ok: false, refusal: "crew_clash" });
    expect(await aboard()).toEqual([rae.id]);
  });

  it("changes nobody when the person leaving is already in the roll call", async () => {
    const { db, shop, trip, rae, ask, swap, aboard } = await crewed();
    const owner = (await listStaff(db, shop.id)).find((entry) => entry.roles.includes("owner"));
    if (!owner) throw new Error("no owner");
    await ask(true);
    await expect(
      recordCrewRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        personId: rae.id,
        recordedByPersonId: owner.person.id,
        status: "not_boarded",
        checkpoint: "departure",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(await swap()).toEqual({ ok: false, refusal: "refused" });
    expect(await aboard()).toEqual([rae.id]);
  });
});
