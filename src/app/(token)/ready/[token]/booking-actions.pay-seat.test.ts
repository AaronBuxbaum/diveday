import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadySeatData } from "@/features/boarding/ready-page";
import { redirectedTo as landingOf } from "@/test/harness";
import {
  aHeldReadyPage,
  aLiveReadyPage,
  aReleasedReadyPage,
  type LiveReadyPageOverrides,
} from "@/test/ready-page";
import { aBookingCheckout } from "@/test/stripe-money";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";
import { EMPTY_DB } from "@/test/sentinel-db";

/**
 * Issue #2474: a party lead pays for one seat they added, from a bearer-token
 * page. The action spends the per-IP booking bucket, honours the page's own
 * gate, and hands the db function the lead and the seat; which seats are
 * chargeable is pinned in `src/features/money/party-seat-checkout.test.ts`.
 */

vi.mock("@/features/money/party-seat-checkout", () => ({
  startPartySeatCheckout: vi.fn(),
}));
vi.mock("@/lib/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications")>();
  return { ...actual, publicAppUrl: vi.fn(() => "https://diveday.example") };
});
vi.mock("./action-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./action-helpers")>();
  return { ...actual, contextFor: vi.fn() };
});

const { startPartySeatCheckout } = await import("@/features/money/party-seat-checkout");
const { checkRateLimit } = await import("@/lib/platform/rate-limit");
const { contextFor } = await import("./action-helpers");
const { payForPartySeatFromReady } = await import("./booking-actions");

const TOKEN = "ready-token";
const LEAD = "0f2a9c1e-1111-4222-8333-444444444444";
const SEAT = "0f2a9c1e-5555-4666-8777-888888888888";

function form(seat: string | null): FormData {
  const data = new FormData();
  if (seat !== null) data.set("seatBookingId", seat);
  return data;
}

async function redirectedTo(seat: string | null = SEAT): Promise<string> {
  return landingOf(() => payForPartySeatFromReady(TOKEN, form(seat)));
}

function context(over: LiveReadyPageOverrides = {}) {
  withSeat(
    aLiveReadyPage({ canPayPartySeats: true, diver: { email: "lead@example.com" }, ...over }),
  );
}

function withSeat(data: ReadySeatData) {
  vi.mocked(contextFor).mockResolvedValue({
    ok: true,
    db: EMPTY_DB,
    bookingId: LEAD,
    ownLocale: null,
    delivered: false,
    data,
  });
}

beforeEach(() => {
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, retryAfterMs: 0 });
  context();
  vi.mocked(startPartySeatCheckout).mockResolvedValue({
    ok: true,
    reused: false,
    checkout: aBookingCheckout({ checkoutUrl: "https://checkout.example/pay" }),
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("payForPartySeatFromReady", () => {
  it("opens a checkout for the named seat, led by this booking, returning to the party panel", async () => {
    await expect(redirectedTo()).resolves.toBe("https://checkout.example/pay");
    expect(startPartySeatCheckout).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        shopId: "shop-1",
        tripId: "trip-1",
        leadBookingId: LEAD,
        seatBookingId: SEAT,
        customerEmail: "lead@example.com",
        successUrl: `https://diveday.example/ready/${TOKEN}?pay=seat-paid#party-seats`,
      }),
    );
  });

  it("charges nothing when the page would not have drawn the button", async () => {
    context({ canPayPartySeats: false });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=seat-pay`);
    expect(startPartySeatCheckout).not.toHaveBeenCalled();
  });

  it("charges nothing without a seat id in the post", async () => {
    await expect(redirectedTo(null)).resolves.toBe(`/ready/${TOKEN}?error=seat-pay`);
    expect(startPartySeatCheckout).not.toHaveBeenCalled();
  });

  it("charges nothing on a held seat", async () => {
    withSeat(aHeldReadyPage());
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}`);
    expect(startPartySeatCheckout).not.toHaveBeenCalled();
  });

  it("charges nothing on a seat the desk released", async () => {
    withSeat(aReleasedReadyPage());
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=seat-pay`);
    expect(startPartySeatCheckout).not.toHaveBeenCalled();
  });

  it("charges nothing once the per-IP bucket is empty", async () => {
    vi.mocked(checkRateLimit).mockResolvedValue({ allowed: false, retryAfterMs: 1000 });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=rate`);
    expect(startPartySeatCheckout).not.toHaveBeenCalled();
  });

  it("comes back with a quiet notice when the db refuses", async () => {
    vi.mocked(startPartySeatCheckout).mockResolvedValue({ ok: false, reason: "invalid" });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=seat-pay#party-seats`);
  });
});
