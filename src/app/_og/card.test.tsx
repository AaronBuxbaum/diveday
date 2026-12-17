// @vitest-environment jsdom
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { LOGO_MARK_CIRCLES, LOGO_MARK_VIEWBOX, LogoMark } from "@/components/Logo";
import { OG_COLORS, OG_MARK_SIZE, ogMarkCircles } from "./card";

afterEach(cleanup);

/**
 * The link-preview cards render in someone else's chat window and nowhere
 * else, so nothing in the normal loop — no page, no screenshot, no visual
 * baseline — ever shows a person that the brand mark on them is wrong. That is
 * how a single plain circle stood in for the three-bubble mark on all four
 * cards, and how a 40px-to-48px rescale then landed on one card and left the
 * other three behind, each still individually plausible (FU-20260812).
 *
 * This file holds the mark's geometry; the Biome rules `ogCardChrome`,
 * `ogShopCard`, `ogOwnCard` and `ogRootRenderer` hold each card's source.
 */

const APP = path.join(process.cwd(), "src/app");

const NAMED_CARDS = [path.join(APP, "link-card", "route.tsx")];

async function cardFiles(): Promise<string[]> {
  const found: string[] = NAMED_CARDS.filter((file) => existsSync(file));
  async function walk(directory: string) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.name === "opengraph-image.tsx" || entry.name === "twitter-image.tsx")
        found.push(full);
    }
  }
  await walk(APP);
  return found.sort();
}

describe("the mark's geometry has one home", () => {
  it("derives the card's bubbles from LogoMark's viewBox coordinates", () => {
    // The 48px box is the 24px viewBox at 2x: a center-and-radius circle
    // becomes a top-left corner and a diameter. These are the numbers the four
    // cards used to carry by hand.
    expect(ogMarkCircles(48)).toEqual([
      { left: 4, top: 24, size: 20, color: OG_COLORS.primary, opacity: 1 },
      { left: 24, top: 11, size: 14, color: OG_COLORS.primary, opacity: 0.75 },
      { left: 35, top: 5, size: 8, color: OG_COLORS.accent, opacity: 1 },
    ]);
    expect(ogMarkCircles()).toEqual(ogMarkCircles(OG_MARK_SIZE));
  });

  it("rescales every bubble together, so a resize cannot land on some of them", () => {
    // The drift that actually happened: the box grew and the circles did not.
    const small = ogMarkCircles(40);
    const large = ogMarkCircles(64);
    expect(small).toHaveLength(LOGO_MARK_CIRCLES.length);
    for (const [index, circle] of small.entries()) {
      expect(large[index].size).toBeGreaterThan(circle.size);
      expect(large[index].left).toBeGreaterThan(circle.left);
    }
    // The largest bubble still sits at the bottom left and the coral one at the
    // top right — the mark ascends at any size.
    expect(large[0].top).toBeGreaterThan(large[2].top);
    expect(large[0].left).toBeLessThan(large[2].left);
    expect(large.at(-1)?.color).toBe(OG_COLORS.accent);
  });

  it("draws the DOM mark from that same list", () => {
    const { container } = render(<LogoMark />);
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("viewBox")).toBe(`0 0 ${LOGO_MARK_VIEWBOX} ${LOGO_MARK_VIEWBOX}`);
    const circles = [...container.querySelectorAll("circle")].map((circle) => ({
      cx: Number(circle.getAttribute("cx")),
      cy: Number(circle.getAttribute("cy")),
      r: Number(circle.getAttribute("r")),
      fill: circle.getAttribute("fill"),
    }));
    expect(circles).toEqual(
      LOGO_MARK_CIRCLES.map((circle) => ({
        cx: circle.cx,
        cy: circle.cy,
        r: circle.r,
        fill: circle.tone === "accent" ? "var(--accent)" : "currentColor",
      })),
    );
    // The rationed coral is the top bubble and only the top bubble (ADR-0004).
    expect(LOGO_MARK_CIRCLES.filter((circle) => circle.tone === "accent")).toHaveLength(1);
  });
});

describe("the link-preview cards", () => {
  it("finds all six cards", async () => {
    const files = await cardFiles();
    expect(files.map((file) => path.relative(APP, file))).toEqual([
      path.join("(marketing)", "water", "[area]", "opengraph-image.tsx"),
      path.join("(token)", "recap", "[token]", "opengraph-image.tsx"),
      path.join("link-card", "route.tsx"),
      path.join("s", "[shopSlug]", "conditions", "opengraph-image.tsx"),
      path.join("s", "[shopSlug]", "opengraph-image.tsx"),
      path.join("s", "[shopSlug]", "trips", "[id]", "opengraph-image.tsx"),
    ]);
  });
});
