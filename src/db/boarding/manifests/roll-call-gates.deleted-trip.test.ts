import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rollCallEventsBothSubjects, tripsWithDeleted } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import "@/test/harness";
import { rollCallScenes } from "@/test/roll-call-scenes";
import { rollCallOpenOnTrip } from "./roll-call";
import { scheduledOrCountingHeads } from "./roll-call-gates";

const ctx = fileScopedShopContext();
const { boat, sceneOf, offline, idOf, setTrip, cancelled, witnessed } = rollCallScenes(ctx);
const refusal = { diver: "booking_unavailable", crew: "trip_unavailable" };
const deleted = () => ({ deletedAt: nowDate() });
const marks = () =>
  ctx.db
    .select({ id: rollCallEventsBothSubjects.id })
    .from(rollCallEventsBothSubjects)
    .where(eq(rollCallEventsBothSubjects.tripId, boat.tripId));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("a deleted departure's head count", () => {
  it.each(["diver", "crew"] as const)(
    "takes no new %s mark, and draws no control",
    async (kind) => {
      const { send } = sceneOf(ctx.db, kind);
      await setTrip(ctx.db, deleted());
      const refused = { ok: false, reason: refusal[kind] };
      expect(await send()).toStrictEqual(refused);
      expect(await send(offline)).toStrictEqual(refused);
      expect(await marks()).toEqual([]);
      expect(await rollCallOpenOnTrip(ctx.db, boat.shopId, boat.tripId)).toBe(false);
    },
  );

  it.each(["diver", "crew"] as const)(
    "takes no new %s mark once called off, though it was counting heads",
    async (kind) => {
      const { send } = sceneOf(ctx.db, kind);
      idOf(await send());
      await setTrip(ctx.db, { ...cancelled(3), ...deleted() });
      expect(await send({ status: "not_boarded" })).toStrictEqual({
        ok: false,
        reason: refusal[kind],
      });
      expect(await marks()).toHaveLength(1);
    },
  );

  it("still answers a phone resending a diver's mark it already holds", async () => {
    vi.stubEnv("DIVEDAY_OFFLINE_ROLL_CALL_WITNESS", "1");
    const scene = sceneOf(ctx.db, "diver");
    const tap = await witnessed(scene);
    const eventId = idOf(await scene.send(tap));
    await setTrip(ctx.db, deleted());
    expect(await scene.send(tap)).toMatchObject({ ok: true, eventId, duplicate: true });
    expect(await marks()).toHaveLength(1);
  });
});

describe("scheduledOrCountingHeads", () => {
  const open = async () =>
    (
      await ctx.db
        .select({ id: tripsWithDeleted.id })
        .from(tripsWithDeleted)
        .where(scheduledOrCountingHeads(tripsWithDeleted, boat.tripId))
    ).some((trip) => trip.id === boat.tripId);

  it("is asked of the departure, whichever way it is read", async () => {
    expect(await open()).toBe(true);
    await setTrip(ctx.db, deleted());
    expect(await open()).toBe(false);
  });
});
