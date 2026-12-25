import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeManifestEvents } from "@/db/boarding/manifest-events";
import { fileScopedShopContext } from "@/test/db";
import { rollCallScenes, TAP } from "@/test/roll-call-scenes";
import { recordRollCall } from "./roll-call";

const ctx = fileScopedShopContext();
const { boat } = rollCallScenes(ctx);

type SeatMark = Parameters<typeof recordRollCall>[1];
const seatMark = (over: Partial<SeatMark> = {}) =>
  recordRollCall(ctx.db, {
    shopId: boat.shopId,
    tripId: boat.tripId,
    bookingId: boat.bookingId,
    recordedByPersonId: boat.ownerId,
    checkpoint: "after_dive_1",
    status: "not_boarded",
    ...over,
  });

let unsubscribe = () => {};
afterEach(() => unsubscribe());

describe("the departure's other open screens", () => {
  it("hear once about each mark written, and nothing about a resend or a refusal", async () => {
    const heard = vi.fn();
    unsubscribe = subscribeManifestEvents(boat.shopId, boat.tripId, heard);
    const tap = { clientEventId: TAP };
    expect(await seatMark(tap)).toMatchObject({ ok: true });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(await seatMark(tap)).toMatchObject({ ok: true, duplicate: true });
    expect(await seatMark({ status: "cleared" })).toMatchObject({ ok: false });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe("the erasure fence", () => {
  const held = async () =>
    (
      await ctx.db.execute<{ mode: string }>(
        sql`select mode from pg_locks where locktype = 'advisory' and classid::bigint = (hashtext('boarding_certification_evidence')::bigint & 4294967295)`,
      )
    ).rows.map((row) => row.mode);

  it("is held by a mark with a note, and not by one without", async () => {
    expect(await seatMark({ note: "   " })).toMatchObject({ ok: true });
    expect(await held()).toEqual([]);
    expect(await seatMark({ note: "Last seen at the mooring line" })).toMatchObject({ ok: true });
    expect(await held()).toEqual(["ShareLock"]);
  });
});
