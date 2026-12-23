import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { record } from "@/test/narrow";

vi.mock("next/og", () => ({
  ImageResponse: class ImageResponse {
    constructor(
      public readonly body: unknown,
      public readonly options: unknown,
    ) {}
  },
}));

const mocks = vi.hoisted(() => ({ allowSvgRasterization: vi.fn() }));

vi.mock("@/features/public-site/og-rasterizer", () => ({
  allowSvgRasterization: mocks.allowSvgRasterization,
}));

import { LINK_CARD_SIZE, sharedLinkCardImage } from "@/lib/public-site/site-metadata";
import { GET } from "./route";

/**
 * A route handler, not a metadata convention file, so Next generates neither the URL nor the
 * `<meta>` tags from one source: these pin that the route and the unfurl agree.
 */
describe("the shared link card", () => {
  it("rasterizes at the size its metadata promises, and unblocks SVG first", async () => {
    const response: unknown = await GET();

    // ADR 20260804-og-svg-rasterizer: skipping this severs the socket mid-stream rather than
    // returning an error, so it is asserted and not reviewed.
    expect(mocks.allowSvgRasterization).toHaveBeenCalledOnce();
    expect(record(response).options).toEqual(LINK_CARD_SIZE);
    expect({
      width: sharedLinkCardImage.width,
      height: sharedLinkCardImage.height,
    }).toEqual({ width: LINK_CARD_SIZE.width, height: LINK_CARD_SIZE.height });
  });

  it("is served at the URL the metadata sends crawlers to", () => {
    // Renaming this directory changes the route and nothing else, so the `og:image` would point at
    // a 404 that no page, screenshot or visual baseline can show anybody.
    const segment = path.basename(path.dirname(fileURLToPath(import.meta.url)));
    expect(sharedLinkCardImage.url).toBe(`/${segment}`);
  });
});
