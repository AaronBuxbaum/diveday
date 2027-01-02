import { sql } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { tripsWithDeleted } from "@/db/schema";
import { liveChannel } from "@/lib/platform/live-channel";
import { fileScopedShopContext } from "@/test/db";
import { insertShop } from "@/test/rows";
import { manifestRevision, publishManifestEvent } from "./manifest-events";

vi.mock("@/lib/platform/live-channel", () => ({ liveChannel: vi.fn(() => null) }));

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
  await db.execute(sql`savepoint before_refusal`);
  await expect(publishManifestEvent(db, shop.id, nowhere)).resolves.toBeUndefined();
  await db.execute(sql`rollback to savepoint before_refusal`);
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
