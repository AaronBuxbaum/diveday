import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { fakeImageResponse } from "@/test/fake-image-response";
import { EMPTY_DB } from "@/test/sentinel-db";
import "@/test/harness";

vi.mock("next/og", () => ({
  ImageResponse: class ImageResponse {
    constructor(
      public readonly body: unknown,
      public readonly options: { headers?: Record<string, string> },
    ) {}
  },
}));

const mocks = vi.hoisted(() => ({
  getShopBySlug: vi.fn(),
  allowSvgRasterization: vi.fn(),
}));

vi.mock("@/db/shop-setup/shops", () => ({ getShopBySlug: mocks.getShopBySlug }));
vi.mock("@/features/public-site/og-rasterizer", () => ({
  allowSvgRasterization: mocks.allowSvgRasterization,
}));

import ScheduleOpenGraphImage from "./opengraph-image";

describe("shop Open Graph image", () => {
  // Under Next's default `max-age=0`, every crawler fetch would read the shop, fetch its logo and
  // rasterize.
  it("lets the CDN hold the shop's card for an hour", async () => {
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    mocks.getShopBySlug.mockResolvedValue({ id: "shop-1", name: "Blue Mantis", logoUrl: null });
    const card = fakeImageResponse(
      await ScheduleOpenGraphImage({
        params: Promise.resolve({ shopSlug: "blue-mantis" }),
      }),
    );
    expect(card.options.headers?.["cache-control"]).toBe(
      "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
    );
  });

  it("holds the generic card for an unknown shop only as long as a trip card", async () => {
    // A slug nobody owns today may be a shop's tomorrow.
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    mocks.getShopBySlug.mockResolvedValue(undefined);
    const card = fakeImageResponse(
      await ScheduleOpenGraphImage({
        params: Promise.resolve({ shopSlug: "nobody-yet" }),
      }),
    );
    expect(card.options.headers?.["cache-control"]).toBe(
      "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
    );
  });
});
