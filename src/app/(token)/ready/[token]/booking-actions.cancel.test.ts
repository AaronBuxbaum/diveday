import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { appDb } from "@/test/app-db";
import "@/test/fake-analytics";
import { redirectedTo as landingOf } from "@/test/harness";
import { aLiveReadyPage } from "@/test/ready-page";
import { EMPTY_DB } from "@/test/sentinel-db";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";

/**
 * A party lead's own cancel on /ready (batch 6 item 10): the seats
 * `selfCancelBooking` released with the lead are each refunded under the same
 * policy and named on the trail as the lead's act. The lead is emailed, and so
 * is a released seat with an address of its own; a seat without one is not.
 */

vi.mock("@/db/bookings/bookings", () => ({ addPartySeat: vi.fn(), selfCancelBooking: vi.fn() }));
vi.mock("@/db/money/refunds", () => ({ refundBookingOnCancellation: vi.fn() }));
vi.mock("@/db/platform/operations", () => ({
  recordDiverSelfCancel: vi.fn(async () => ({ id: "e1" })),
}));
vi.mock("@/features/bookings/booking-cancelled-notice", () => ({
  sendBookingCancelledNotice: vi.fn(),
}));
vi.mock("./action-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./action-helpers")>();
  return { ...actual, contextFor: vi.fn() };
});

const { selfCancelBooking } = await import("@/db/bookings/bookings");
const { refundBookingOnCancellation } = await import("@/db/money/refunds");
const { recordDiverSelfCancel } = await import("@/db/platform/operations");
const { sendBookingCancelledNotice } = await import("@/features/bookings/booking-cancelled-notice");
const { contextFor } = await import("./action-helpers");
const { cancelMyBookingAction } = await import("./booking-actions");

const TRANSACTING_DB = appDb(
  Object.assign(Object.create(EMPTY_DB), {
    transaction: <T>(act: (tx: AppDb) => Promise<T>) => act(EMPTY_DB),
  }),
);
const TOKEN = "ready-token";
const LEAD = "0f2a9c1e-1111-4222-8333-444444444444";

async function redirectedTo(): Promise<string> {
  return landingOf(() => cancelMyBookingAction(TOKEN));
}

beforeEach(() => {
  vi.mocked(contextFor).mockResolvedValue({
    ok: true,
    db: TRANSACTING_DB,
    bookingId: LEAD,
    ownLocale: null,
    delivered: true,
    data: aLiveReadyPage(),
  });
  vi.mocked(refundBookingOnCancellation).mockResolvedValue({
    status: "refunded",
    amountCents: 12_000,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("cancelMyBookingAction with a party", () => {
  it("asks for the party, refunds each released seat, and emails the lead and no address-less seat", async () => {
    vi.mocked(selfCancelBooking).mockResolvedValue({
      ok: true,
      party: {
        cancelled: [{ bookingId: "milo", seatName: "Milo Ortiz", ownAddress: false }],
        stayed: [{ bookingId: "pia", seatName: "Pia Ortiz" }],
      },
    });

    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?cancelled=1`);

    expect(selfCancelBooking).toHaveBeenCalledWith(expect.anything(), {
      shopId: "shop-1",
      bookingId: LEAD,
      withUnclaimedParty: true,
    });
    expect(vi.mocked(refundBookingOnCancellation).mock.calls.map(([, input]) => input)).toEqual([
      { shopId: "shop-1", bookingId: LEAD },
      { shopId: "shop-1", bookingId: "milo" },
    ]);
    expect(recordDiverSelfCancel).toHaveBeenCalledWith(expect.anything(), {
      shopId: "shop-1",
      bookingId: "milo",
      refunded: true,
      party: { leadBookingId: LEAD, seatName: "Milo Ortiz" },
    });
    expect(sendBookingCancelledNotice).toHaveBeenCalledTimes(1);
    // The lead's email says how many seats went with them and how many stayed.
    expect(vi.mocked(sendBookingCancelledNotice).mock.calls[0]?.[1]).toMatchObject({
      bookingId: LEAD,
      party: { cancelled: 1, stayed: 1 },
    });
  });

  it("emails a released seat that has its own address (batch 6 layer 2 review)", async () => {
    vi.mocked(selfCancelBooking).mockResolvedValue({
      ok: true,
      party: {
        cancelled: [
          { bookingId: "milo", seatName: "Milo Ortiz", ownAddress: true },
          { bookingId: "tom", seatName: "Tom Ortiz", ownAddress: false },
        ],
        stayed: [],
      },
    });

    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?cancelled=1`);

    expect(vi.mocked(sendBookingCancelledNotice).mock.calls.map(([, input]) => input)).toEqual([
      expect.objectContaining({ bookingId: LEAD, cancelledBy: "diver" }),
      expect.objectContaining({ bookingId: "milo", cancelledBy: "diver", from: "booked" }),
    ]);
  });

  it("keeps going to the next seat when one seat's refund throws", async () => {
    vi.mocked(selfCancelBooking).mockResolvedValue({
      ok: true,
      party: {
        cancelled: [{ bookingId: "milo", seatName: "Milo Ortiz", ownAddress: false }],
        stayed: [],
      },
    });
    vi.mocked(refundBookingOnCancellation)
      .mockRejectedValueOnce(new Error("db blip"))
      .mockResolvedValueOnce({ status: "refunded", amountCents: 12_000 });

    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?cancelled=1`);
    expect(refundBookingOnCancellation).toHaveBeenCalledTimes(2);
  });
});
