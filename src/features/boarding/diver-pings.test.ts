import { beforeEach, describe, expect, it, vi } from "vitest";
import { recordPushDevice } from "@/db/messages/push-subscriptions";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import { recordHelpRequest } from "@/features/messages/help-requests/store";
import { fileScopedShopContext } from "@/test/db";
import { record } from "@/test/narrow";
import { markBookingRunningLate } from "./running-late";

// Mocked at the transport boundary: who is pushed, and the words, are real.
vi.mock("@/lib/messages/notifications/web-push", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications/web-push")>();
  return { ...actual, sendWebPush: vi.fn() };
});
const { sendWebPush } = await import("@/lib/messages/notifications/web-push");

const ctx = fileScopedShopContext();

beforeEach(() => {
  vi.mocked(sendWebPush).mockReset();
  vi.mocked(sendWebPush).mockResolvedValue({ status: "sent" });
  vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
  vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
  vi.stubEnv("VAPID_SUBJECT", "mailto:ops@dive.day");
});

/** A seat on a seeded departure, and an owner's phone with alerts on. */
async function seatAndOwnerPhone() {
  const { db, shop } = ctx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (row) => row.title === "Two-Tank Reef — Molasses & French",
  );
  const owner = (await listShopStaff(db, shop.id)).find(
    (member) => member.accountStatus === "active" && member.roles.includes("owner"),
  );
  if (!trip || !owner) throw new Error("expected a seeded trip and owner");
  const [seat] = await getTripRoster(db, shop.id, trip.id);
  if (!seat) throw new Error("expected a seeded seat");
  await recordPushDevice(db, {
    shopId: shop.id,
    personId: owner.personId,
    endpoint: "https://fcm.googleapis.com/fcm/send/owner-phone",
    p256dh: "p",
    auth: "a",
  });
  const now = new Date(trip.startsAt.getTime() - 60 * 60 * 1000);
  return { db, shop, trip, seat, now };
}

const pushedBodies = () =>
  vi.mocked(sendWebPush).mock.calls.map(([, payload]) => record(payload).body);

describe("pingCrewAboutDiver", () => {
  it("pushes the crew when a diver asks for help finding the group, once", async () => {
    const { db, shop, trip, seat, now } = await seatAndOwnerPhone();
    const ask = { shopId: shop.id, bookingId: seat.booking.id, kind: "find_group" as const, now };

    expect(await recordHelpRequest(db, ask)).toMatchObject({ ok: true });
    expect(pushedBodies()).toEqual([
      `${seat.person.fullName} asked for help with finding their group on ${trip.title}.`,
    ]);

    // The same open ask again is not news.
    await recordHelpRequest(db, ask);
    expect(sendWebPush).toHaveBeenCalledTimes(1);
  });

  it("pushes the crew when a diver says they are running late, and not when they say it again", async () => {
    const { db, shop, trip, seat, now } = await seatAndOwnerPhone();
    const tap = { shopId: shop.id, bookingId: seat.booking.id, now };

    expect(await markBookingRunningLate(db, tap)).toMatchObject({ status: "marked" });
    expect(pushedBodies()).toEqual([`${seat.person.fullName} is running late for ${trip.title}.`]);

    expect(await markBookingRunningLate(db, tap)).toMatchObject({ status: "already" });
    expect(sendWebPush).toHaveBeenCalledTimes(1);
  });

  it("never fails the diver's tap when the push service is down", async () => {
    vi.mocked(sendWebPush).mockRejectedValue(new Error("push service down"));
    const { db, shop, seat, now } = await seatAndOwnerPhone();
    expect(
      await markBookingRunningLate(db, { shopId: shop.id, bookingId: seat.booking.id, now }),
    ).toMatchObject({ status: "marked" });
  });
});
