// source-read-ok: the grounds a brand colour is checked against are copies of globals.css's own, and only the stylesheet says when a copy has drifted.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND_DARK_GROUND, BRAND_DARK_SURFACE, BRAND_DEFAULT_SURFACE } from "./brand";

describe("the grounds a brand colour is checked against", () => {
  /**
   * The constants are copies of globals.css's dark palette, and a copy drifts.
   * If the ground moves and this does not, the derivation goes on clearing a
   * colour against a ground nothing paints — which is the same silent failure
   * the issue describes, one layer down.
   */
  it("checks the grounds globals.css actually paints at depth", async () => {
    const css = await readFile(path.join(process.cwd(), "src/app/globals.css"), "utf8");
    const darkBlock = /@media \(prefers-color-scheme: dark\) \{\s*:root \{([\s\S]*?)\n {2}\}/.exec(
      css,
    );
    expect(darkBlock, "globals.css no longer has a dark :root block").not.toBeNull();
    const declared = (name: string) =>
      new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`).exec(darkBlock?.[1] ?? "")?.[1];
    expect(declared("background")).toBe(BRAND_DARK_GROUND);
    expect(declared("surface")).toBe(BRAND_DARK_SURFACE);

    const light = /^:root \{([\s\S]*?)\n\}/m.exec(css);
    expect(/--background:\s*(#[0-9a-f]{6})/.exec(light?.[1] ?? "")?.[1]).toBe(
      BRAND_DEFAULT_SURFACE,
    );
  });
});
