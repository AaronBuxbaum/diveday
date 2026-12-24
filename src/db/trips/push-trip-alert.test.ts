import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { personRoles, pushSubscriptions, tripAssignments, userAccounts } from "@/db/schema";
import { listShopStaff, setStaffAccountStatus } from "@/features/accounts/staff-accounts";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { ensureTripAssignment } from "@/test/rows";
import { upcomingTripsWithCounts } from "./trips-queries.test-support";

// Mocked at the transport boundary: who is chosen, and the words, are the
// real code under test.
vi.mock("@/lib/messages/notifications/web-push", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications/web-push")>();
  return { ...actual, sendWebPush: vi.fn() };
});

const { sendWebPush } = await import("@/lib/messages/notifications/web-push");
const { pushTripAlert, recordPushDevice } = await import("@/db/messages/push-subscriptions");

const ctx = fileScopedShopContext();
const ENDPOINT = "https://fcm.googleapis.com/fcm/send/staffer-device";
const words = () => ({ title: "Roll call still open", body: "Two-Tank Reef" });

/** An active, non-owner staffer with alerts on, crewing a seeded departure. */
async function following() {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  const staffer = (await listShopStaff(db, shop.id)).find(
    (member) => member.accountStatus === "active" && !member.roles.includes("owner"),
  );
  if (!trip || !staffer) throw new Error("expected a seeded trip and staffer");
  await ensureTripAssignment(db, { shopId: shop.id, tripId: trip.id, personId: staffer.personId });
  await recordPushDevice(db, {
    shopId: shop.id,
    personId: staffer.personId,
    endpoint: ENDPOINT,
    p256dh: "p",
    auth: "a",
  });
  const push = () => pushTripAlert(db, shop.id, trip.id, { url: "/x", words });
  return { db, shop, trip, staffer, push };
}

beforeEach(() => {
  vi.mocked(sendWebPush).mockReset();
  vi.mocked(sendWebPush).mockResolvedValue({ status: "sent" });
  vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
  vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
  vi.stubEnv("VAPID_SUBJECT", "mailto:ops@dive.day");
});

/**
 * The stale-roll-call push says a boat has somebody unaccounted for. It reaches
 * the departure's crew and the owners who are still staff, never a device left
 * behind by a disabled login or a demotion.
 */
describe("pushTripAlert's recipients", () => {
  it("pushes an active staffer crewing the departure", async () => {
    const { push } = await following();
    expect(await push()).toBe(1);
  });

  it("stops pushing a staffer taken off the crew, with alerts still on", async () => {
    const { db, trip, staffer, push } = await following();
    await db
      .delete(tripAssignments)
      .where(
        and(eq(tripAssignments.tripId, trip.id), eq(tripAssignments.personId, staffer.personId)),
      );
    expect(await push()).toBe(0);
  });

  it("pushes an owner about every departure, crewed or not", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const owner = (await listShopStaff(db, shop.id)).find(
      (member) => member.accountStatus === "active" && member.roles.includes("owner"),
    );
    if (!owner || trips.length < 2) throw new Error("expected a seeded owner and two trips");
    await recordPushDevice(db, {
      shopId: shop.id,
      personId: owner.personId,
      endpoint: "https://fcm.googleapis.com/fcm/send/owner-device",
      p256dh: "p",
      auth: "a",
    });
    for (const trip of trips.slice(0, 2)) {
      vi.mocked(sendWebPush).mockClear();
      await pushTripAlert(db, shop.id, trip.id, { url: "/x", words });
      expect(vi.mocked(sendWebPush).mock.calls.map(([target]) => target.endpoint)).toContain(
        "https://fcm.googleapis.com/fcm/send/owner-device",
      );
    }
  });

  it("skips a follower whose login was disabled, even with the row left behind", async () => {
    const { db, staffer, push } = await following();
    await db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.id, staffer.userAccountId));
    expect(await push()).toBe(0);
    expect(sendWebPush).not.toHaveBeenCalled();
  });

  it("skips a follower who no longer holds a staff role", async () => {
    const { db, staffer, push } = await following();
    for (const role of STAFF_ROLES) {
      await db
        .delete(personRoles)
        .where(and(eq(personRoles.personId, staffer.personId), eq(personRoles.role, role)));
    }
    expect(await push()).toBe(0);
  });
});

describe("pushTripAlert delivery outcomes", () => {
  it("deletes a subscription the push service reports as gone", async () => {
    vi.mocked(sendWebPush).mockResolvedValue({ status: "gone" });
    const { db, staffer, push } = await following();

    expect(await push()).toBe(0);
    expect(
      await db
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.personId, staffer.personId)),
    ).toEqual([]);
  });

  it("keeps a subscription that merely failed", async () => {
    vi.mocked(sendWebPush).mockResolvedValue({ status: "failed" });
    const { db, staffer, push } = await following();

    expect(await push()).toBe(0);
    expect(
      await db
        .select()
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.personId, staffer.personId)),
    ).toHaveLength(1);
  });

  it("returns zero when the transport rejects", async () => {
    vi.mocked(sendWebPush).mockRejectedValue(new Error("transport exploded"));
    const { push } = await following();

    await expect(push()).resolves.toBe(0);
  });
});

describe("setStaffAccountStatus", () => {
  it("drops a disabled staffer's manifest subscriptions", async () => {
    const { db, shop, staffer } = await following();
    expect(
      await setStaffAccountStatus(db, {
        shopId: shop.id,
        personId: staffer.personId,
        userAccountId: staffer.userAccountId,
        status: "disabled",
      }),
    ).toEqual({ ok: true });
    const left = await db
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.personId, staffer.personId));
    expect(left).toEqual([]);
  });
});
