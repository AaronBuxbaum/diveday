import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getShopYear: vi.fn(), render: vi.fn() }));
vi.mock("next/og", () => ({
  ImageResponse: class extends Response {
    constructor(element: unknown) {
      super("image", { headers: { "Content-Type": "image/png" } });
      mocks.render(element);
    }
  },
}));
vi.mock("@/features/reports/reporting/store", () => ({}));
vi.mock("@/features/reports/reporting/year", () => ({
  getShopYear: mocks.getShopYear,
}));
vi.mock("@/i18n/request", () => ({ requestLocale: async () => "en-US" }));
vi.mock("@/features/public-site/og-rasterizer", () => ({
  allowSvgRasterization: async () => {},
}));

import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, signInAs } from "@/test/harness";
import { GET } from "./route";

const ctx = fileScopedShopContext();

beforeEach(async () => {
  await signInAs("owner");
  mocks.getShopYear.mockReset();
  mocks.render.mockReset();
  mocks.getShopYear.mockResolvedValue({
    year: 2025,
    startsOn: "2025-02-01",
    endsOn: "2025-02-28",
    firstDay: "2025-02-01",
    lastDay: "2025-02-28",
    openedThisYear: false,
    today: "2026-10-26",
    divers: 3,
    monthDivers: [{ month: "2025-02", divers: 3 }],
    days: [{ day: "2025-02-12", boats: 1, divers: 3, aboard: 3, seats: 6 }],
    boats: [],
    sites: [],
  });
});

describe("report card", () => {
  it("reads exactly the selected month and labels the card with that month", async () => {
    const response = await GET(new Request("http://localhost/card?month=2025-02"), {
      params: Promise.resolve({ shopSlug: "blue-mantis" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.getShopYear).toHaveBeenCalledWith(
      expect.anything(),
      ctx.shop.id,
      expect.objectContaining({
        startsOn: "2025-02-01",
        endsOn: "2025-02-28",
      }),
    );
    expect(mocks.render.mock.calls[0]?.[0].props.copy.range).toBe("February 2025");
  });

  it("rejects an invalid month instead of silently printing a year", async () => {
    const response = await GET(new Request("http://localhost/card?month=2025-13"), {
      params: Promise.resolve({ shopSlug: "blue-mantis" }),
    });
    expect(response.status).toBe(400);
    expect(mocks.getShopYear).not.toHaveBeenCalled();
  });

  it("turns a captain away to the reports notice without reading the year", async () => {
    await signInAs("captain");
    expect(
      await redirectedTo(() =>
        GET(new Request("http://localhost/card?month=2025-02"), {
          params: Promise.resolve({ shopSlug: ctx.shop.slug }),
        }),
      ),
    ).toBe(`/shop/${ctx.shop.slug}?notice=reports-not-authorized`);
    expect(mocks.getShopYear).not.toHaveBeenCalled();
  });
});
