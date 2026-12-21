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
  readMorningReport: vi.fn(),
  allowSvgRasterization: vi.fn(),
}));

vi.mock("@/db/shop-setup/shops", () => ({ getShopBySlug: mocks.getShopBySlug }));
vi.mock("@/features/public-site/morning-report", () => ({
  readMorningReport: mocks.readMorningReport,
}));
vi.mock("@/features/public-site/og-rasterizer", () => ({
  allowSvgRasterization: mocks.allowSvgRasterization,
}));

import MorningReportImage from "./opengraph-image";

/** Every string the card draws, in order. */
function textOf(node: unknown): string[] {
  if (typeof node === "string") return [node];
  if (Array.isArray(node)) return node.flatMap(textOf);
  if (node && typeof node === "object" && "props" in node) {
    return textOf((node as { props: { children?: unknown } }).props.children);
  }
  return [];
}

describe("Morning Report share card", () => {
  it("prints when the dive was, with its zone, and a neutral word for a site nobody named", async () => {
    vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
    mocks.getShopBySlug.mockResolvedValue({
      id: "shop-1",
      name: "Blue Mantis",
      defaultLocale: "en-US",
      timezone: "America/New_York",
      morningReportEnabled: true,
    });
    mocks.readMorningReport.mockResolvedValue({
      days: [
        {
          date: "2026-12-03",
          dives: [
            {
              tripId: "t",
              diveNumber: 1,
              at: new Date("2026-12-03T15:30:00Z"),
              siteName: null,
              boatName: null,
              visibility: "20 m",
              current: null,
              species: [],
            },
          ],
        },
      ],
      next: null,
    });
    const card = fakeImageResponse(
      await MorningReportImage({
        params: Promise.resolve({ shopSlug: "blue-mantis" }),
      }),
    );
    const text = textOf(card.body).join(" | ").replace(/\s/gu, " ");
    expect(text).toContain("Thu, Dec 3, 10:30");
    expect(text).toMatch(/EST/);
    expect(text).toContain("Site not named");
    expect(text).not.toContain("Today");
  });

  it("draws the plain card while the shop's Morning Report is off", async () => {
    mocks.readMorningReport.mockClear();
    mocks.getShopBySlug.mockResolvedValue({ id: "shop-1", morningReportEnabled: false });
    await MorningReportImage({ params: Promise.resolve({ shopSlug: "blue-mantis" }) });
    expect(mocks.readMorningReport).not.toHaveBeenCalled();
  });
});
