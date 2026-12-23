import { getDb } from "@/db/client";
import { anElement, elementOf } from "@/test/element-of";
import "@/test/harness";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-i18n-request";
import type { ReadyPageData } from "@/features/boarding/ready-page";
import {
  aCancelledReadyPage,
  aHeldReadyPage,
  aLiveReadyPage,
  aReleasedReadyPage,
} from "@/test/ready-page";
import { EMPTY_DB } from "@/test/sentinel-db";

vi.mock("@/features/platform/render-connection", () => ({
  connectionForRoute: vi.fn(async () => undefined),
}));
vi.mock("@/db/bookings/booking-capabilities", async (original) => ({
  ...(await original<typeof import("@/db/bookings/booking-capabilities")>()),
  verifyBookingCapability: vi.fn(async () => ({
    bookingId: "booking",
    shopId: "shop",
    tripEndsAt: new Date("2099-10-26T16:00:00Z"),
    delivered: true,
  })),
}));
vi.mock("@/features/boarding/ready", () => ({
  getBookedCard: vi.fn(),
  getReadyPageData: vi.fn(),
}));
vi.mock("@/features/bookings/seat-claims/store", async (original) => ({
  ...(await original<typeof import("@/features/bookings/seat-claims/store")>()),
  issuePartySeatClaims: vi.fn(async () => []),
}));

import { getBookedCard, getReadyPageData } from "@/features/boarding/ready";
import { issuePartySeatClaims } from "@/features/bookings/seat-claims/store";
import { ReadyBookedShell } from "./_components/ReadyBookedShell";
import { default as ReadyTokenPage } from "./page";

const trip = {
  id: "trip",
  title: "Reef",
  startsAt: new Date("2099-10-26T12:00:00Z"),
  endsAt: new Date("2099-10-26T16:00:00Z"),
};
afterEach(() => vi.clearAllMocks());
describe("the booked opening with optional date actions", () => {
  it.each([
    ["a live seat", aLiveReadyPage({ detail: { trip } }), true],
    ["a held seat", aHeldReadyPage({ detail: { trip } }), true],
    ["a released seat", aReleasedReadyPage({ detail: { trip } }), false],
    ["a cancelled seat", aCancelledReadyPage({ detail: { trip } }), false],
    [
      "a departure called off",
      aLiveReadyPage({ departureCancelled: true, detail: { trip } }),
      false,
    ],
    [
      "a boat already home",
      aLiveReadyPage({
        detail: { trip: { startsAt: new Date("2000-01-02T13:00:00Z") } },
      }),
      false,
    ],
  ] as const)(
    "returns the narrow booked card before readiness resolves to %s",
    async (_standing, loaded, opensClaims) => {
      const pending = Promise.withResolvers<ReadyPageData | null>();
      vi.mocked(getReadyPageData).mockReturnValueOnce(pending.promise);
      vi.mocked(getBookedCard).mockResolvedValueOnce({
        trip,
        shop: {
          name: "Reef",
          slug: "reef",
          timezone: "UTC",
          defaultLocale: "en-US",
          dockCallMinutes: 30,
          walletPassesEnabled: true,
        },
        pickup: { time: null, location: null },
        greetingName: "Sam",
        bookingCancelled: false,
        departureCancelled: false,
        milestone: null,
        ticket: { photoUrl: null, sighting: null },
      });
      // If the route awaits the full loader above its booked card, this cannot
      // resolve and the normal test timeout exposes the first-paint regression.
      const result = elementOf(
        await ReadyTokenPage({
          params: Promise.resolve({ token: "synthetic" }),
          searchParams: Promise.resolve({ booked: "1" }),
        }),
        ReadyBookedShell,
      );
      expect(anElement(result.props.dateActions).props.fallback).toBeNull();
      expect(getReadyPageData).toHaveBeenCalledTimes(1);
      expect(issuePartySeatClaims).not.toHaveBeenCalled();
      pending.resolve(loaded);
      await pending.promise;
      await Promise.resolve();
      if (!opensClaims) expect(issuePartySeatClaims).not.toHaveBeenCalled();
      else
        expect(issuePartySeatClaims).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
          shopId: "shop",
          leadBookingId: "booking",
        });
    },
  );
});

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
});
