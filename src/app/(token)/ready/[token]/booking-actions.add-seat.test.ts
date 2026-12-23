import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-analytics";
import { redirectedTo as landingOf } from "@/test/harness";
import { aHeldReadyPage, aLiveReadyPage, aReleasedReadyPage } from "@/test/ready-page";
import { EMPTY_DB } from "@/test/sentinel-db";
import "@/test/fake-rate-limit";
import "@/test/fake-request-ip";

/**
 * "Add a seat" from the shared readiness link (security review of layer 8,
 * D3): besides the per-IP booking bucket, the seats one booking adds spend
 * from a bucket keyed by **that booking**, so one link cannot be sprayed from
 * many addresses to fill a boat. The page-data half (a lead the page could
 * charge pays first) is pinned in `src/features/boarding/ready.test.ts`.
 */

vi.mock("@/db/bookings/bookings", () => ({ addPartySeat: vi.fn(), selfCancelBooking: vi.fn() }));
vi.mock("./action-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./action-helpers")>();
  return { ...actual, contextFor: vi.fn() };
});

const { addPartySeat } = await import("@/db/bookings/bookings");
const { checkRateLimit, RATE_LIMITS, rateLimitKey } = await import("@/lib/platform/rate-limit");
const { contextFor } = await import("./action-helpers");
const { addSeatFromReady } = await import("./booking-actions");

const TOKEN = "ready-token";
const BOOKING_ID = "0f2a9c1e-1111-4222-8333-444444444444";

function form(seatName: string): FormData {
  const data = new FormData();
  data.set("seatName", seatName);
  return data;
}

async function redirectedTo(): Promise<string> {
  return landingOf(() => addSeatFromReady(TOKEN, form("Milo Reyes")));
}

beforeEach(() => {
  vi.mocked(checkRateLimit).mockResolvedValue({ allowed: true, retryAfterMs: 0 });
  vi.mocked(contextFor).mockResolvedValue({
    ok: true,
    db: EMPTY_DB,
    bookingId: BOOKING_ID,
    ownLocale: null,
    delivered: true,
    data: aLiveReadyPage({ canAddSeat: true }),
  });
  vi.mocked(addPartySeat).mockResolvedValue({ ok: true, bookingId: "milo" });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("addSeatFromReady", () => {
  it("spends a per-booking bucket before adding the seat", async () => {
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?saved=seat#party-seats`);
    expect(checkRateLimit).toHaveBeenCalledWith(
      rateLimitKey("ready-add-seat", "booking", BOOKING_ID),
      RATE_LIMITS.readyAddSeatByBooking,
    );
  });

  it("adds nothing once that booking's bucket is empty", async () => {
    const bookingKey = rateLimitKey("ready-add-seat", "booking", BOOKING_ID);
    vi.mocked(checkRateLimit).mockImplementation(async (key) =>
      key === bookingKey
        ? { allowed: false, retryAfterMs: 1000 }
        : { allowed: true, retryAfterMs: 0 },
    );
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}?error=rate`);
    expect(addPartySeat).not.toHaveBeenCalled();
  });

  it.each([
    ["a held seat", aHeldReadyPage(), ""],
    ["a seat the desk released", aReleasedReadyPage(), "?error=seat"],
  ])("adds nothing on %s", async (_standing, data, query) => {
    vi.mocked(contextFor).mockResolvedValue({
      ok: true,
      db: EMPTY_DB,
      bookingId: BOOKING_ID,
      ownLocale: null,
      delivered: true,
      data,
    });
    await expect(redirectedTo()).resolves.toBe(`/ready/${TOKEN}${query}`);
    expect(addPartySeat).not.toHaveBeenCalled();
  });
});
