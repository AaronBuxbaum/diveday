import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { bookings, peopleWithRemoved } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { NOBODY, rollCallScenes } from "@/test/roll-call-scenes";
import { readOfflineReviewIdentity, reviewPersonIsCurrent } from "./offline-review-identity";

const ctx = fileScopedShopContext();
const { boat } = rollCallScenes(ctx);

async function seat() {
  const [row] = await ctx.db.select().from(bookings).where(eq(bookings.id, boat.bookingId));
  if (!row) throw new Error("seat missing");
  return row;
}
type Asked = Parameters<typeof readOfflineReviewIdentity>[1];
async function read(over: Partial<Asked> = {}) {
  const { personId, offlineAssignmentGeneration } = await seat();
  return readOfflineReviewIdentity(ctx.db, {
    shopId: boat.shopId,
    tripId: boat.tripId,
    bookingId: boat.bookingId,
    personId,
    assignmentGeneration: offlineAssignmentGeneration,
    ...over,
  });
}
const erase = async () =>
  ctx.db
    .update(peopleWithRemoved)
    .set({ deletedAt: nowDate(), anonymizedAt: nowDate() })
    .where(eq(peopleWithRemoved.id, (await seat()).personId));

it("names the witnessed diver, and says whether the seat is still theirs", async () => {
  const { offlineAssignmentGeneration } = await seat();
  expect(await read()).toEqual({ name: "Write Diver", sameAssignment: true });
  const moved = { name: "Write Diver", sameAssignment: false };
  expect(await read({ assignmentGeneration: offlineAssignmentGeneration + 1 })).toEqual(moved);
  expect(await read({ tripId: NOBODY })).toEqual(moved);
  expect(await read({ bookingId: NOBODY })).toEqual(moved);
  await ctx.db
    .update(bookings)
    .set({ identityUnconfirmedAt: nowDate() })
    .where(eq(bookings.id, boat.bookingId));
  expect(await read()).toEqual(moved);
});

it("names nobody once the diver is erased, or to another shop", async () => {
  const nobody = { name: null, sameAssignment: false };
  expect(await read({ shopId: NOBODY })).toEqual(nobody);
  expect((await read()).name).toBe("Write Diver");
  await erase();
  expect(await read()).toEqual(nobody);
});

it("takes a reviewed mark only for the diver it was made for, confirmed and not erased", async () => {
  const { personId } = await seat();
  const current = (holder: string, unconfirmed: Date | null, witnessed: string | undefined) =>
    reviewPersonIsCurrent(ctx.db, boat.shopId, holder, unconfirmed, witnessed);
  expect(await current(personId, null, personId)).toBe(true);
  expect(await current(personId, null, undefined)).toBe(false);
  expect(await current(personId, null, boat.ownerId)).toBe(false);
  expect(await current(personId, nowDate(), personId)).toBe(false);
  await erase();
  expect(await current(personId, null, personId)).toBe(false);
});
