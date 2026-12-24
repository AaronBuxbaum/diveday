import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bookings } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { rollCallScenes } from "@/test/roll-call-scenes";
import { getTripManifest, recordRollCall } from "./manifests";

const ctx = fileScopedShopContext();
const { boat, sceneOf, witnessed } = rollCallScenes(ctx);

beforeEach(() => vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1"));
afterEach(() => vi.unstubAllEnvs());

const setSeat = (values: Partial<typeof bookings.$inferInsert>) =>
  ctx.db.update(bookings).set(values).where(eq(bookings.id, boat.bookingId));
const savedCopy = () => witnessed(sceneOf(ctx.db, "diver"));
const sync = (copy: Awaited<ReturnType<typeof savedCopy>>) =>
  recordRollCall(ctx.db, {
    ...copy,
    clientEventId: crypto.randomUUID(),
    shopId: boat.shopId,
    tripId: boat.tripId,
    bookingId: boat.bookingId,
    recordedByPersonId: boat.ownerId,
    status: "boarded",
  });
const boardedAtTheDock = async () => {
  const manifest = await getTripManifest(ctx.db, boat.shopId, boat.tripId, "departure");
  return manifest?.divers.find((diver) => diver.bookingId === boat.bookingId)?.rollCall?.state;
};

describe("a released seat the device then boards", () => {
  it("comes back with its number, so the mark that brought it back stands", async () => {
    await setSeat({ status: "no_show" });
    const copy = await savedCopy();
    expect(await sync(copy)).toMatchObject({ ok: true });
    const [seat] = await ctx.db.select().from(bookings).where(eq(bookings.id, boat.bookingId));
    expect(seat?.status).toBe("booked");
    expect(await boardedAtTheDock()).toBe("boarded");
    expect((await savedCopy()).rollCallWitness).toBeTruthy();
  });
});

describe("a mark saved on the phone", () => {
  it("applies while the seat stands, and after a write about something else", async () => {
    const copy = await savedCopy();
    await setSeat({ wantsNitrox: true });
    expect(await sync(copy)).toMatchObject({ ok: true });
  });

  it("goes to review once any statement has changed the seat, until the phone saves again", async () => {
    const copy = await savedCopy();
    await setSeat({ status: "cancelled" });
    await setSeat({ status: "booked" });
    expect(await sync(copy)).toMatchObject({ ok: false, reason: "review_required" });
    expect(await sync(await savedCopy())).toMatchObject({ ok: true });
  });
});
