import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { recordPushDevice } from "@/db/messages/push-subscriptions";
import { tripsWithDeleted } from "@/db/schema";
import { sendWebPush } from "@/lib/messages/notifications/web-push";
import { liveChannel } from "@/lib/platform/live-channel";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { charterContext, markSeat } from "@/test/training-mark-context";
import {
  manifestRevision,
  publishManifestEvent,
  publishManifestEventsForPerson,
} from "./manifest-events";

vi.mock("@/lib/platform/live-channel", () => ({ liveChannel: vi.fn(() => null) }));
vi.mock("@/lib/messages/notifications/web-push", { spy: true });

const ctx = fileScopedShopContext();

async function twoTrips() {
  const [one, two] = await ctx.db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .limit(2);
  if (!one || !two) throw new Error("expected two seeded departures");
  return [one.id, two.id] as const;
}

it("counts each change to one departure, and leaves every other alone", async () => {
  const { db, shop } = ctx;
  const [changed, quiet] = await twoTrips();
  const before = await manifestRevision(db, shop.id, changed);
  const quietBefore = await manifestRevision(db, shop.id, quiet);
  await publishManifestEvent(db, shop.id, changed);
  await publishManifestEvent(db, shop.id, changed);
  expect(await manifestRevision(db, shop.id, changed)).toBe(before + 2);
  expect(await manifestRevision(db, shop.id, quiet)).toBe(quietBefore);
});

it("neither counts nor shows another shop's departure", async () => {
  const { db, shop } = ctx;
  const [tripId] = await twoTrips();
  const other = await insertShop(db);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await publishManifestEvent(db, shop.id, tripId);
  expect(await manifestRevision(db, other.id, tripId)).toBe(0);
  warn.mockRestore();
});

it("never fails the write it follows, and says the signal was lost", async () => {
  const { db, shop } = ctx;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const nowhere = "11111111-1111-4111-8111-111111111111";
  const send = vi.fn(async () => {});
  vi.mocked(liveChannel).mockReturnValue({ send, ticket: vi.fn() });
  await db.execute(sql`savepoint before_refusal`);
  await expect(publishManifestEvent(db, shop.id, nowhere)).resolves.toBeUndefined();
  await db.execute(sql`rollback to savepoint before_refusal`);
  expect(send).not.toHaveBeenCalled();
  vi.mocked(liveChannel).mockReset();
  expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
    event: "manifest_events.revision_unwritten",
    tripId: nowhere,
  });
  warn.mockRestore();
});

it("tells open screens the new number at once, and never fails the write when it cannot", async () => {
  const { db, shop } = ctx;
  const [tripId] = await twoTrips();
  const before = await manifestRevision(db, shop.id, tripId);
  const send = vi.fn(async () => {});
  vi.mocked(liveChannel).mockReturnValue({ send, ticket: vi.fn() });
  await publishManifestEvent(db, shop.id, tripId);
  expect(send).toHaveBeenCalledWith(
    `/manifest/${shop.id}/${tripId}`,
    JSON.stringify({ revision: before + 1 }),
  );
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  send.mockRejectedValue(new Error("no answer"));
  await expect(publishManifestEvent(db, shop.id, tripId)).resolves.toBeUndefined();
  expect(await manifestRevision(db, shop.id, tripId)).toBe(before + 2);
  expect(JSON.parse(String(warn.mock.calls[0]?.[0]))).toMatchObject({
    event: "manifest_events.live_unsent",
    tripId,
  });
  warn.mockRestore();
  vi.mocked(liveChannel).mockReset();
});

it("counts a change on every boat before waiting for the live channel", async () => {
  const { db, shop } = ctx;
  const [first, second] = await twoTrips();
  const before = await manifestRevision(db, shop.id, second);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const counted: number[] = [];
  const send = vi.fn(async () => {
    counted.push(await manifestRevision(db, shop.id, second));
    await held;
  });
  vi.mocked(liveChannel).mockReturnValue({ send, ticket: vi.fn() });
  const publishing = publishManifestEvent(db, shop.id, first, second);
  await vi.waitFor(() => expect(counted).toHaveLength(2));
  expect(counted).toEqual([before + 1, before + 1]);
  release();
  await publishing;
  vi.mocked(liveChannel).mockReset();
});

it("wakes the page a phone has frozen, on a departure that changed", async () => {
  const { db, shop } = ctx;
  vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
  vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
  vi.stubEnv("VAPID_SUBJECT", "mailto:ops@dive.day");
  vi.mocked(sendWebPush).mockResolvedValue({ status: "sent" });
  const trip = await insertTrip(db, shop.id, { startsAt: nowDate() });
  await recordPushDevice(db, {
    shopId: shop.id,
    personId: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL),
    endpoint: "https://fcm.googleapis.com/fcm/send/device-a",
    p256dh: "p",
    auth: "a",
  });
  await publishManifestEvent(db, shop.id, trip.id);
  expect(sendWebPush).toHaveBeenCalledTimes(1);
  vi.unstubAllEnvs();
});

it("counts a change to a course on the charter whose seat is marked as its training dive", async () => {
  const marked = await charterContext(ctx);
  await markSeat(marked);
  const before = await manifestRevision(marked.db, marked.shop.id, marked.charter.id);
  await publishManifestEvent(marked.db, marked.shop.id, marked.course.tripId);
  expect(await manifestRevision(marked.db, marked.shop.id, marked.charter.id)).toBe(before + 1);
});

it("counts a change to a person on each departure they hold a seat on", async () => {
  const { db, shop } = ctx;
  const person = await insertPerson(db, shop.id);
  const [theirs, other] = [await insertTrip(db, shop.id), await insertTrip(db, shop.id)];
  await insertBooking(db, { shopId: shop.id, tripId: theirs.id, personId: person.id });
  await publishManifestEventsForPerson(db, shop.id, person.id);
  expect(await manifestRevision(db, shop.id, theirs.id)).toBe(1);
  expect(await manifestRevision(db, shop.id, other.id)).toBe(0);
});
