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

vi.mock("@/db/money/checkouts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db/money/checkouts")>()),
  startBalanceCheckout: vi.fn(),
  startBookingCheckout: vi.fn(),
}));
vi.mock("@/lib/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications")>();
  return { ...actual, publicAppUrl: vi.fn(() => "https://diveday.example") };
});
vi.mock("./action-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./action-helpers")>();
  return { ...actual, contextFor: vi.fn() };
});

const { startBalanceCheckout, startBookingCheckout } = await import("@/db/money/checkouts");
const { contextFor } = await import("./action-helpers");
const { payFromReady } = await import("./booking-actions");

const TOKEN = "ready-token";
const BOOKING = "0f2a9c1e-1111-4222-8333-444444444444";
const opened = {
  ok: true as const,
  reused: false,
  checkout: aBookingCheckout({ checkoutUrl: "https://checkout.example/pay" }),
};

function context(over: LiveReadyPageOverrides) {
  withSeat(aLiveReadyPage({ diver: { email: "pat@example.com" }, ...over }));
}

function withSeat(data: ReadySeatData) {
  vi.mocked(contextFor).mockResolvedValue({
    ok: true,
    db: EMPTY_DB,
    bookingId: BOOKING,
    ownLocale: null,
    delivered: false,
    data,
  });
}

const pay = () => landingOf(() => payFromReady(TOKEN, new FormData()));

beforeEach(() => {
  vi.mocked(startBalanceCheckout).mockResolvedValue(opened);
  vi.mocked(startBookingCheckout).mockResolvedValue(opened);
});
afterEach(() => {
  vi.clearAllMocks();
});

describe("payFromReady", () => {
  it("opens the balance's checkout for this booking when a deposit left one", async () => {
    context({ payableBalanceCents: 13_000 });
    await expect(pay()).resolves.toBe("https://checkout.example/pay");
    expect(startBookingCheckout).not.toHaveBeenCalled();
    const [, input] = vi.mocked(startBalanceCheckout).mock.calls[0] ?? [];
    expect(input).toMatchObject({
      shopId: "shop-1",
      bookingId: BOOKING,
      customerEmail: "pat@example.com",
      successUrl: `https://diveday.example/ready/${TOKEN}?pay=paid`,
    });
    expect(input?.describeLine({ tripTitle: "Reef" })).toBe("Balance — Reef");
  });

  it("charges nothing when neither the fare nor a balance is payable", async () => {
    context({ payableBalanceCents: null });
    await expect(pay()).resolves.toBe(`/ready/${TOKEN}?error=pay`);
    expect(startBalanceCheckout).not.toHaveBeenCalled();
    expect(startBookingCheckout).not.toHaveBeenCalled();
  });

  it("charges nothing on a seat the desk released", async () => {
    withSeat(aReleasedReadyPage());
    await expect(pay()).resolves.toBe(`/ready/${TOKEN}?error=pay`);
    expect(startBalanceCheckout).not.toHaveBeenCalled();
    expect(startBookingCheckout).not.toHaveBeenCalled();
  });

  it("charges nothing on a seat whose diver staff have not confirmed", async () => {
    withSeat(aHeldReadyPage({ depositBalanceCents: 13_000 }));
    await expect(pay()).resolves.toBe(`/ready/${TOKEN}`);
    expect(startBalanceCheckout).not.toHaveBeenCalled();
  });

  it("brings the diver back with a notice when the balance was settled meanwhile", async () => {
    context({ payableBalanceCents: 13_000 });
    vi.mocked(startBalanceCheckout).mockResolvedValue({ ok: false, reason: "already_paid" });
    await expect(pay()).resolves.toBe(`/ready/${TOKEN}?error=pay`);
  });
});
