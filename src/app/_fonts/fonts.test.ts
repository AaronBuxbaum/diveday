import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";

/** The symbols subset is the verified ten-glyph binary, under 5KB. */

const dir = path.join(process.cwd(), "src/app/_fonts");

it("pins the verified ten-glyph binary rather than silently accepting a different cmap", () => {
  const bytes = readFileSync(path.join(dir, "noto-sans-symbols-2-symbols-400.woff2"));
  expect(bytes.length).toBeLessThan(5000);
  // fontTools 4.68.0: cmap, outlines and advances compared with the original
  // committed font. A replacement needs that same verification and pixel review.
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(
    "7574c863b9fb2a5f81ee81ce302f6ea08b77fa8cf98e0d332934a0dd589ab0da",
  );
});
