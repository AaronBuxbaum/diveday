// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-analytics";
import type { IssueAndDeliverWaiverResult } from "@/db/waivers/waiver-delivery";

const next: {
  waiver: IssueAndDeliverWaiverResult | null | Error;
  notice: Error | null;
  flySafe: Error | null;
} = vi.hoisted(() => ({ waiver: null, notice: null, flySafe: null }));
const logged = vi.hoisted(() => vi.fn());

vi.mock("@/db/waivers/waiver-join-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/waivers/waiver-join-send")>()),
  openJoinSignStep: async () => null,
  issueWaiverOnJoin: async () => {
    if (next.waiver instanceof Error) throw next.waiver;
    return next.waiver;
  },
}));
vi.mock("@/db/trips/trip-rescheduled", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/trips/trip-rescheduled")>();
  return {
    ...actual,
    sendSeatMoveNotice: async (...args: Parameters<typeof actual.sendSeatMoveNotice>) => {
      if (next.notice) throw next.notice;
      return actual.sendSeatMoveNotice(...args);
    },
  };
});
vi.mock("@/db/safety/fly-safe-correction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/safety/fly-safe-correction")>();
  return {
    ...actual,
    correctFlySafeForPerson: async (...args: Parameters<typeof actual.correctFlySafeForPerson>) => {
      if (next.flySafe) throw next.flySafe;
      return actual.correctFlySafeForPerson(...args);
    },
  };
});
vi.mock("@/lib/platform/log", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform/log")>()),
  log: logged,
}));

import { listStaff } from "@/db/trips/trips";
import { fileScopedShopContext } from "@/test/db";
import { insertTrip } from "@/test/rows";
import { moveSeat, seatDiver } from "./seat-diver";

const ctx = fileScopedShopContext();

afterEach(() => {
  Object.assign(next, { waiver: null, notice: null, flySafe: null });
  logged.mockReset();
});

async function seat() {
  const { db, shop } = ctx;
  const trip = await insertTrip(db, shop.id);
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("seeded staff missing");
  const seated = await seatDiver(db, {
    shopId: shop.id,
    tripId: trip.id,
    actorPersonId: staff.person.id,
    diver: { fullName: "Wren Alder" },
    entry: "roster",
    refusals: "specific",
    participantType: "diver",
  });
  if (!seated.ok) throw new Error(`setup seat failed: ${seated.reason}`);
  return { seated, trip, actorPersonId: staff.person.id };
}

const issued = { bookingId: "seat", diverName: "Wren Alder" };

describe("what the desk is told about a seat's waiver", () => {
  it.each([
    ["not_needed", { ...issued, ok: false, reason: "already_completed" }],
    ["failed", { ...issued, ok: false, reason: "error" }],
    ["sent", { ...issued, ok: true, token: null, delivery: "sent", path: "/ready/x/forms" }],
  ] as const)("is %s, with no link to hand over", async (waiver, answer) => {
    next.waiver = answer;
    const { seated } = await seat();
    expect(seated.waiver).toBe(waiver);
    expect(seated.waiverPath).toBeUndefined();
  });

  it("hands over the forms page when nothing could be sent", async () => {
    next.waiver = {
      ...issued,
      ok: true,
      token: null,
      delivery: "no_email",
      path: "/ready/x/forms",
    };
    const { seated } = await seat();
    expect(seated).toMatchObject({ waiver: "not_delivered", waiverPath: "/ready/x/forms" });
  });
});

describe("moveSeat when every consequence throws", () => {
  it("keeps the move, says what failed, and logs only the kind of failure", async () => {
    const { db, shop } = ctx;
    const { seated, trip, actorPersonId } = await seat();
    const target = await insertTrip(db, shop.id);
    Object.assign(next, {
      waiver: new TypeError("Wren Alder"),
      notice: new RangeError("Wren Alder"),
      flySafe: new SyntaxError("Wren Alder"),
    });

    const moved = await moveSeat(db, {
      shopId: shop.id,
      fromTripId: trip.id,
      toTripId: target.id,
      bookingId: seated.bookingId,
      actorPersonId,
    });

    expect(moved).toMatchObject({
      ok: true,
      toTripId: target.id,
      waiver: "failed",
      notice: "failed",
      flySafe: "failed",
    });
    const { bookingId } = seated;
    expect(logged.mock.calls).toEqual([
      ["booking.waiver_on_join_failed", "error", { bookingId, errorCode: "TypeError" }],
      ["booking.seat_move_notice_failed", "error", { bookingId, errorCode: "RangeError" }],
      ["booking.fly_safe_correction_failed", "error", { bookingId, errorCode: "SyntaxError" }],
    ]);
  });
});
