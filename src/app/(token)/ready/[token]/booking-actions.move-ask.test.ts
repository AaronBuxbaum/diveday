import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-analytics";
import type { ReadySeatData } from "@/features/boarding/ready-page";
import { redirectedTo as landingOf } from "@/test/harness";
import {
  aHeldReadyPage,
  aLiveReadyPage,
  aReleasedReadyPage,
  type LiveReadyPageOverrides,
} from "@/test/ready-page";
import { EMPTY_DB } from "@/test/sentinel-db";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";

/**
 * "Ask to move" from the readiness link (H-20261014-ask-to-move). The page's own read decides,
 * never the form: only an `open` ask is filed, a held seat is refused before
 * anything is read off the form, and the booking filed is the link's own.
 */

vi.mock("@/db/bookings/bookings", () => ({ addPartySeat: vi.fn(), selfCancelBooking: vi.fn() }));
vi.mock("@/db/messages/inbound-messages", () => ({ recordMoveAsk: vi.fn() }));
vi.mock("@/features/bookings/move-ask-alerts", () => ({ alertStaffToMoveAsk: vi.fn() }));
vi.mock("./action-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./action-helpers")>();
  return { ...actual, contextFor: vi.fn() };
});

const { recordMoveAsk } = await import("@/db/messages/inbound-messages");
const { alertStaffToMoveAsk } = await import("@/features/bookings/move-ask-alerts");
const { checkRateLimit } = await import("@/lib/platform/rate-limit");
const { contextFor } = await import("./action-helpers");
const { askToMoveAction } = await import("./booking-actions");

const TOKEN = "ready-token";
const TRIP_ID = "0f2a9c1e-2222-4222-8333-444444444444";
const BOOKING_ID = "0f2a9c1e-1111-4222-8333-444444444444";

function withPage(data: Pick<LiveReadyPageOverrides, "moveAsk">) {
  withSeat(aLiveReadyPage({ trip: { id: TRIP_ID }, ...data }));
}

function withSeat(data: ReadySeatData) {
  vi.mocked(contextFor).mockResolvedValue({
    ok: true,
    db: EMPTY_DB,
    bookingId: BOOKING_ID,
    ownLocale: null,
    delivered: true,
    data,
  });
}

async function redirectedTo(note = "Any Saturday", tripId = TRIP_ID): Promise<string> {
  const form = new FormData();
  form.set("note", note);
  form.set("tripId", tripId);
  // A posted booking id is ignored: the link names the booking.
  form.set("bookingId", "11111111-1111-4111-8111-111111111111");
  return landingOf(() => askToMoveAction(TOKEN, form));
}

beforeEach(() => {
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, retryAfterMs: 0 });
  vi.mocked(recordMoveAsk).mockResolvedValue({ status: "recorded", id: "m1" });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("askToMoveAction", () => {
  it("files the link's own booking with the diver's note", async () => {
    withPage({ moveAsk: "open" });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?saved=move-ask#move-ask`);
    expect(recordMoveAsk).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        shopId: "shop-1",
        bookingId: BOOKING_ID,
        expectedTripId: TRIP_ID,
        note: "Any Saturday",
      }),
    );
    // #2667: the filed ask is what may email owners and managers.
    expect(alertStaffToMoveAsk).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ shopId: "shop-1", messageId: "m1" }),
    );
  });

  it("files nothing for a seat the page offers no ask on", async () => {
    withPage({ moveAsk: null });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=move-ask`);
    expect(recordMoveAsk).not.toHaveBeenCalled();
  });

  it("files nothing twice: an asked seat lands on the asked state, not on Sent", async () => {
    withPage({ moveAsk: { note: "Any Saturday", sentAt: new Date("2026-07-21T13:30:00Z") } });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}#move-ask`);
    expect(recordMoveAsk).not.toHaveBeenCalled();
  });

  // Dive-domain review F1 of layer r4-1: nothing new recorded is not "Sent".
  it("says nothing was sent when an ask already stood", async () => {
    withPage({ moveAsk: "open" });
    vi.mocked(recordMoveAsk).mockResolvedValue({ status: "already" });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}#move-ask`);
    // Nothing new filed, nobody emailed again.
    expect(alertStaffToMoveAsk).not.toHaveBeenCalled();
  });

  it("files nothing for a seat the desk released", async () => {
    withSeat(aReleasedReadyPage({ trip: { id: TRIP_ID } }));
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=move-ask`);
    expect(recordMoveAsk).not.toHaveBeenCalled();
  });

  it("refuses a held seat before anything else", async () => {
    withSeat(aHeldReadyPage({ trip: { id: TRIP_ID } }));
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}`);
    expect(recordMoveAsk).not.toHaveBeenCalled();
  });

  it("refuses a form displayed for a different departure than the validated booking", async () => {
    withPage({ moveAsk: "open" });
    await expect(redirectedTo("Old date", "0f2a9c1e-3333-4222-8333-444444444444")).resolves.toBe(
      `/ready/${TOKEN}?error=move-ask`,
    );
    expect(recordMoveAsk).not.toHaveBeenCalled();
  });

  it("does not acknowledge or alert when a concurrent move invalidates the write", async () => {
    withPage({ moveAsk: "open" });
    vi.mocked(recordMoveAsk).mockResolvedValue({ status: "not_found" });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=move-ask`);
    expect(alertStaffToMoveAsk).not.toHaveBeenCalled();
  });

  it("keeps a bounded lock refusal inline without claiming the request was sent", async () => {
    withPage({ moveAsk: "open" });
    vi.mocked(recordMoveAsk).mockRejectedValue(new Error("busy", { cause: { code: "55P03" } }));
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=move-ask`);
    expect(alertStaffToMoveAsk).not.toHaveBeenCalled();
  });

  it("reveals nothing and files nothing for an expired or revoked capability", async () => {
    vi.mocked(contextFor).mockResolvedValue({ ok: false, reason: "invalid" });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}`);
    expect(recordMoveAsk).not.toHaveBeenCalled();
    expect(alertStaffToMoveAsk).not.toHaveBeenCalled();
  });

  it("is throttled per address", async () => {
    withPage({ moveAsk: "open" });
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: false, retryAfterMs: 1000 });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=rate`);
    expect(recordMoveAsk).not.toHaveBeenCalled();
  });
});
