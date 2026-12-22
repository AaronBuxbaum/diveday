import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  peopleWithRemoved,
  personRoles,
  pushSubscriptions,
  shops,
  tripAssignments,
} from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import { fileScopedShopContext } from "@/test/db";
import {
  COALESCE_WINDOW_MS,
  claimDuePushTargets,
  confirmPushDevice,
  deletePushDevice,
  deletePushSubscriptionsById,
  recordPushDevice,
} from "./push-subscriptions";

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/device-a";
const OTHER_ENDPOINT = "https://fcm.googleapis.com/fcm/send/device-b";

// One seeded database for the file and a rolled-back transaction per test.
const ctx = fileScopedShopContext();

beforeEach(() => {
  vi.unstubAllEnvs();
});

/** A seeded departure and an active staffer, neither owner nor manager, crewing it. */
async function context() {
  const { db, shop } = ctx;
  const [trip, other] = await upcomingTripsWithCounts(db, shop.id);
  const staffer = (await listShopStaff(db, shop.id)).find(
    (member) =>
      member.accountStatus === "active" &&
      !member.roles.some((role) => role === "owner" || role === "manager"),
  );
  if (!trip || !other || !staffer) throw new Error("expected two seeded trips and a staffer");
  await db
    .insert(tripAssignments)
    .values({ shopId: shop.id, tripId: trip.id, personId: staffer.personId })
    .onConflictDoNothing();
  const device = {
    shopId: shop.id,
    personId: staffer.personId,
    endpoint: ENDPOINT,
    p256dh: "p",
    auth: "a",
  };
  return { db, shop, trip, other, personId: staffer.personId, device };
}

describe("recordPushDevice", () => {
  it("upserts rather than accumulating rows when a device re-subscribes", async () => {
    const { db, shop, device } = await context();
    expect(await recordPushDevice(db, device)).toEqual({ ok: true });
    expect(await recordPushDevice(db, { ...device, p256dh: "rotated" })).toEqual({ ok: true });

    const rows = await db
      .select()
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.shopId, shop.id), eq(pushSubscriptions.endpoint, ENDPOINT)));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.p256dh).toBe("rotated");
  });

  it("refuses a sixth device for one person", async () => {
    const { db, device } = await context();
    for (let n = 0; n < 5; n += 1) {
      expect(await recordPushDevice(db, { ...device, endpoint: `${ENDPOINT}-${n}` })).toEqual({
        ok: true,
      });
    }
    expect(await recordPushDevice(db, { ...device, endpoint: `${ENDPOINT}-6` })).toEqual({
      ok: false,
      reason: "too_many",
    });
  });

  it("does not reset the coalescing window when a device re-subscribes", async () => {
    const { db, shop, trip, device } = await context();
    await recordPushDevice(db, device);
    const now = trip.startsAt;
    await claimDuePushTargets(db, shop.id, trip.id, now);

    await recordPushDevice(db, { ...device, p256dh: "rotated" });
    expect(await claimDuePushTargets(db, shop.id, trip.id, now)).toEqual([]);
  });
});

describe("claimDuePushTargets", () => {
  it("claims a crew member's device once and then coalesces inside the window", async () => {
    const { db, shop, trip, device } = await context();
    await recordPushDevice(db, device);
    const now = trip.startsAt;

    const first = await claimDuePushTargets(db, shop.id, trip.id, now);
    expect(first.map((target) => target.endpoint)).toContain(ENDPOINT);
    expect(await claimDuePushTargets(db, shop.id, trip.id, now)).toEqual([]);
    const stillInside = new Date(now.getTime() + COALESCE_WINDOW_MS - 1);
    expect(await claimDuePushTargets(db, shop.id, trip.id, stillInside)).toEqual([]);

    const afterWindow = new Date(now.getTime() + COALESCE_WINDOW_MS + 1);
    expect(
      (await claimDuePushTargets(db, shop.id, trip.id, afterWindow)).map((t) => t.endpoint),
    ).toContain(ENDPOINT);
  });

  it("leaves out a staffer who does not crew the departure", async () => {
    const { db, shop, other, personId, device } = await context();
    await db
      .delete(tripAssignments)
      .where(and(eq(tripAssignments.tripId, other.id), eq(tripAssignments.personId, personId)));
    await recordPushDevice(db, device);
    const claimed = await claimDuePushTargets(db, shop.id, other.id, other.startsAt);
    expect(claimed.map((target) => target.endpoint)).not.toContain(ENDPOINT);
  });

  it("follows every departure for a manager who crews none, until they stop being one", async () => {
    const { db, shop, other, personId, device } = await context();
    await db.delete(tripAssignments).where(eq(tripAssignments.personId, personId));
    await db.insert(personRoles).values({ personId, role: "manager" });
    await recordPushDevice(db, device);
    const claimAt = (now: Date) => claimDuePushTargets(db, shop.id, other.id, now);
    expect((await claimAt(other.startsAt)).map((target) => target.endpoint)).toContain(ENDPOINT);

    await db
      .delete(personRoles)
      .where(and(eq(personRoles.personId, personId), eq(personRoles.role, "manager")));
    const afterWindow = new Date(other.startsAt.getTime() + COALESCE_WINDOW_MS + 1);
    expect((await claimAt(afterWindow)).map((target) => target.endpoint)).not.toContain(ENDPOINT);
  });

  it("never claims another shop's devices", async () => {
    const { db, trip, device } = await context();
    await recordPushDevice(db, device);
    expect(
      await claimDuePushTargets(db, "22222222-2222-2222-2222-222222222222", trip.id, trip.startsAt),
    ).toEqual([]);
  });
});

describe("deletePushDevice", () => {
  it("deletes only within the caller's own shop", async () => {
    const { db, shop, device } = await context();
    await recordPushDevice(db, device);

    await deletePushDevice(db, "22222222-2222-2222-2222-222222222222", ENDPOINT);
    expect(await confirmPushDevice(db, shop.id, ENDPOINT)).toBe(true);

    expect(await deletePushDevice(db, shop.id, ENDPOINT)).toEqual({ usedElsewhere: false });
    expect(await confirmPushDevice(db, shop.id, ENDPOINT)).toBe(false);
  });

  it("says when another shop still pushes to the same browser subscription", async () => {
    const { db, shop, device } = await context();
    const [second] = await db
      .insert(shops)
      .values({ name: "Second dock", slug: "push-second-shop", timezone: "UTC" })
      .returning();
    if (!second) throw new Error("missing second shop");
    const [person] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: second.id, fullName: "Two-shop captain" })
      .returning();
    if (!person) throw new Error("missing second person");
    await recordPushDevice(db, device);
    await recordPushDevice(db, { ...device, shopId: second.id, personId: person.id });

    expect(await deletePushDevice(db, shop.id, ENDPOINT)).toEqual({ usedElsewhere: true });
    expect(await confirmPushDevice(db, second.id, ENDPOINT)).toBe(true);
  });
});

describe("confirmPushDevice", () => {
  it("refreshes the clock retention measures from", async () => {
    const { db, shop, device } = await context();
    await recordPushDevice(db, device);
    const old = new Date("2026-01-01T00:00:00Z");
    await db
      .update(pushSubscriptions)
      .set({ confirmedAt: old })
      .where(eq(pushSubscriptions.endpoint, ENDPOINT));

    expect(await confirmPushDevice(db, shop.id, ENDPOINT)).toBe(true);
    const [row] = await db
      .select({ confirmedAt: pushSubscriptions.confirmedAt })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.endpoint, ENDPOINT));
    expect(row?.confirmedAt.getTime()).toBeGreaterThan(old.getTime());
  });
});

describe("deletePushSubscriptionsById", () => {
  it("is a no-op on an empty list rather than deleting everything", async () => {
    const { db, shop, device } = await context();
    await recordPushDevice(db, device);
    await deletePushSubscriptionsById(db, shop.id, []);
    expect(await db.select().from(pushSubscriptions)).toHaveLength(1);
  });

  it("deletes exactly the named rows", async () => {
    const { db, shop, device } = await context();
    for (const endpoint of [ENDPOINT, OTHER_ENDPOINT]) {
      await recordPushDevice(db, { ...device, endpoint });
    }
    const rows = await db.select().from(pushSubscriptions);
    const doomed = rows.find((row) => row.endpoint === ENDPOINT);
    if (!doomed) throw new Error("expected the subscription just inserted");

    await deletePushSubscriptionsById(db, shop.id, [doomed.id]);
    const remaining = await db.select().from(pushSubscriptions);
    expect(remaining.map((row) => row.endpoint)).toEqual([OTHER_ENDPOINT]);
  });
});
