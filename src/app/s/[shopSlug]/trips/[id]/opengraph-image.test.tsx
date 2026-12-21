import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { fakeImageResponse } from "@/test/fake-image-response";
import { EMPTY_DB } from "@/test/sentinel-db";
import "@/test/harness";

vi.mock("next/og", () => ({
  ImageResponse: class ImageResponse {
    constructor(
      public readonly body: unknown,
      public readonly options: unknown,
    ) {}
  },
}));

const mocks = vi.hoisted(() => ({
  getShopBySlug: vi.fn(),
  getTripWithBooked: vi.fn(),
  allowSvgRasterization: vi.fn(),
}));

vi.mock("@/db/shop-setup/shops", () => ({ getShopBySlug: mocks.getShopBySlug }));
vi.mock("@/db/trips/trips", () => ({ getTripWithBooked: mocks.getTripWithBooked }));
vi.mock("@/features/public-site/og-rasterizer", () => ({
  allowSvgRasterization: mocks.allowSvgRasterization,
}));

import TripOpenGraphImage from "./opengraph-image";

describe("trip Open Graph image", () => {
  it("returns a generic card without querying Postgres for a malformed trip id", async () => {
    const response = await TripOpenGraphImage({
      params: Promise.resolve({ shopSlug: "blue-mantis", id: "not-a-uuid" }),
    });

    expect(response).toBeDefined();
    expect(getDb).not.toHaveBeenCalled();
    expect(mocks.getShopBySlug).not.toHaveBeenCalled();
    expect(mocks.getTripWithBooked).not.toHaveBeenCalled();
    expect(mocks.allowSvgRasterization).not.toHaveBeenCalled();
  });

  it("words the seats line in the shop's own language", async () => {
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    mocks.getShopBySlug.mockResolvedValue({
      id: "shop-1",
      name: "Azul Buceo",
      logoUrl: null,
      defaultLocale: "es-ES",
      timezone: "Europe/Madrid",
      currency: "EUR",
    });
    mocks.getTripWithBooked.mockResolvedValue({
      title: "Dos tanques",
      startsAt: new Date("2026-12-05T09:00:00Z"),
      isRehearsal: false,
      conditionsHold: false,
      capacity: 8,
      sellableCapacity: 8,
      booked: 5,
      priceCents: null,
      course: null,
    });
    const card = fakeImageResponse(
      await TripOpenGraphImage({
        params: Promise.resolve({
          shopSlug: "azul-buceo",
          id: "7b0a3c3e-5d2f-4a8e-9c1d-2e3f4a5b6c7d",
        }),
      }),
    );
    const text = JSON.stringify(card.body);
    expect(text).toContain("Quedan 3 plazas");
    expect(text).not.toContain("spots left");
  });

  // Each crawler fetch reads the shop and the trip with its booked list, then rasterizes; Next's
  // default would be `max-age=0`.
  it("lets the CDN hold the card as long as the seat counts it shows", async () => {
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    mocks.getShopBySlug.mockResolvedValue({
      id: "shop-1",
      name: "Blue Mantis",
      logoUrl: null,
      defaultLocale: "en-US",
      timezone: "Pacific/Guam",
      currency: "USD",
    });
    mocks.getTripWithBooked.mockResolvedValue(undefined);
    const generic = fakeImageResponse(
      await TripOpenGraphImage({
        params: Promise.resolve({ shopSlug: "blue-mantis", id: "not-a-uuid" }),
      }),
    );
    expect(generic.options.headers?.["cache-control"]).toBe(
      "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
    );
    const missing = fakeImageResponse(
      await TripOpenGraphImage({
        params: Promise.resolve({
          shopSlug: "blue-mantis",
          id: "7b0a3c3e-5d2f-4a8e-9c1d-2e3f4a5b6c7d",
        }),
      }),
    );
    expect(missing.options.headers?.["cache-control"]).toBe(
      "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
    );
  });
});
