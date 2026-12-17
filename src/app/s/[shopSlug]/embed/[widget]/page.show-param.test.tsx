// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { diverTranslator } from "@/i18n/messages";
import { NotFound } from "@/test/harness";

/** `?show=` names a departure on a shop's own website. */

vi.mock("@/features/platform/shops-cached", () => ({
  shopBySlugCached: vi.fn(async () => ({
    id: "shop-1",
    slug: "blue-mantis",
    defaultLocale: "en-US",
    currency: "USD",
    timezone: "America/New_York",
    depthUnit: "feet",
    embedsEnabled: true,
    coursesEnabled: true,
  })),
}));
vi.mock("@/features/crew-and-boats/boats/store", () => ({
  listBoats: vi.fn(async () => []),
}));
vi.mock("@/db/trips/trips", () => ({
  getTripWithBooked: vi.fn(async () => {
    throw new Error("invalid input syntax for type uuid");
  }),
  pagedUpcomingTripsWithCounts: vi.fn(async () => ({ trips: [] })),
}));
vi.mock("@/i18n/request", () => ({
  requestTranslator: vi.fn(async () => ({ locale: "en-US", t: diverTranslator("en-US") })),
}));
vi.mock("@/lib/messages/notifications", () => ({ publicAppUrl: () => "" }));

import { getTripWithBooked } from "@/db/trips/trips";
import { default as EmbedWidgetPage } from "./page";

describe("the departure widget's ?show=", () => {
  it("is a 404, not a database error, when it is not an id", async () => {
    await expect(
      EmbedWidgetPage({
        params: Promise.resolve({ shopSlug: "blue-mantis", widget: "departure" }),
        searchParams: Promise.resolve({ show: "trip-1" }),
      }),
    ).rejects.toBeInstanceOf(NotFound);
    expect(getTripWithBooked).not.toHaveBeenCalled();
  });
});

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue({} as never);
});
