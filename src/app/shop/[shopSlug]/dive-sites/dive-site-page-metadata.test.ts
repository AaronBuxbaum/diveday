import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-i18n-request";
import { getDb } from "@/db/client";
import { MADE_UP_SHOP, signInAtFakeGate } from "@/test/fake-session";
import { NotFound } from "@/test/harness";
import { SENTINEL_DB } from "@/test/sentinel-db";

const { getSite, getTemplate } = vi.hoisted(() => ({
  getSite: vi.fn(),
  getTemplate: vi.fn(),
}));
vi.mock("@/db/sites/dive-sites", () => ({ getDiveSite: getSite }));
vi.mock("@/db/sites/dive-site-templates", () => ({ getGlobalDiveSiteTemplate: getTemplate }));

import { catalogPageMetadata, librarySitePageMetadata } from "./dive-site-page-metadata";

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
  signInAtFakeGate("captain", {
    shop: { id: "shop-id", slug: "blue-mantis", depthUnit: "meters" },
  });
});

describe("dive site page titles", () => {
  it("uses the published template's name on a catalog preview", async () => {
    getTemplate.mockResolvedValue({ version: { briefing: { name: "Molasses Reef" } } });
    expect(
      await catalogPageMetadata("blue-mantis", { view: "catalog", template: "molasses-reef" }),
    ).toEqual({ title: "Molasses Reef — DiveDay" });
    expect(getTemplate).toHaveBeenCalledWith(
      SENTINEL_DB,
      "molasses-reef",
      expect.objectContaining({
        ...MADE_UP_SHOP,
        id: "shop-id",
        slug: "blue-mantis",
        depthUnit: "meters",
      }),
    );
  });
  it("keeps the destination’s title on the list", async () => {
    expect(await catalogPageMetadata("blue-mantis", {})).toEqual({ title: "Dive sites — DiveDay" });
    expect(getTemplate).not.toHaveBeenCalled();
  });
  it("uses a library site's name only from the authorized shop", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    getSite.mockResolvedValue({ name: "North Reef" });
    expect(await librarySitePageMetadata("blue-mantis", id)).toEqual({
      title: "North Reef — DiveDay",
    });
    expect(getSite).toHaveBeenCalledWith(SENTINEL_DB, "shop-id", id);
  });
  it("does not read a template when authorization refuses", async () => {
    await expect(
      catalogPageMetadata("other-shop", { view: "catalog", template: "molasses-reef" }),
    ).rejects.toBeInstanceOf(NotFound);
    expect(getTemplate).not.toHaveBeenCalled();
  });
  it("does not read a private site's name when the shop gate refuses", async () => {
    await expect(
      librarySitePageMetadata("other-shop", "11111111-1111-4111-8111-111111111111"),
    ).rejects.toBeInstanceOf(NotFound);
    expect(getSite).not.toHaveBeenCalled();
  });
  it("refuses malformed site ids before querying", async () => {
    await expect(librarySitePageMetadata("blue-mantis", "bad-id")).rejects.toBeInstanceOf(NotFound);
    expect(getSite).not.toHaveBeenCalled();
  });
  it("refuses absent library sites without returning another shop's title", async () => {
    getSite.mockResolvedValue(null);
    await expect(
      librarySitePageMetadata("blue-mantis", "11111111-1111-4111-8111-111111111111"),
    ).rejects.toBeInstanceOf(NotFound);
  });
});
