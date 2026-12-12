import { describe, expect, it } from "vitest";
import { imageSizeProblems } from "./check-image-sizes.mjs";

const at = (sizes, block = "<img />") => ({
  file: "src/components/Hero.tsx",
  line: 4,
  sizes,
  block,
});

describe("imageSizeProblems", () => {
  it("refuses a fixed sizes the element's own width class contradicts", () => {
    const { problems } = imageSizeProblems({
      declarations: [at("180px", '<img className="w-32" />')],
      registry: {},
      missing: [],
    });
    expect(problems).toEqual([expect.stringContaining("sizes says 180px but the element's own")]);
  });

  it("refuses a declaration with no registry entry", () => {
    const { problems } = imageSizeProblems({
      declarations: [at("(min-width: 640px) 25vw, 50vw")],
      registry: {},
      missing: [],
    });
    expect(problems).toEqual([expect.stringContaining("no entry in")]);
  });

  it("refuses a registry entry no declaration uses, unless its file is an unstaged deletion", () => {
    const registry = { "src/components/Gone.tsx :: 50vw": { exempt: "a gallery" } };
    expect(imageSizeProblems({ declarations: [], registry, missing: [] }).problems).toEqual([
      expect.stringContaining("stale entry"),
    ]);
    expect(
      imageSizeProblems({ declarations: [], registry, missing: ["src/components/Gone.tsx"] })
        .problems,
    ).toEqual([]);
  });

  it("refuses a slot the declaration under-serves", () => {
    const { problems } = imageSizeProblems({
      declarations: [at("(min-width: 640px) 25vw, 50vw")],
      registry: {
        "src/components/Hero.tsx :: (min-width: 640px) 25vw, 50vw": {
          rendered: { 390: 390, 768: 768, 1280: 1280, 1920: 1920 },
        },
      },
      missing: [],
    });
    expect(problems).toEqual([expect.stringContaining("under-declared")]);
  });

  it("passes an exempt entry and a fixed width that agrees with its class", () => {
    const { problems, derived, exempt } = imageSizeProblems({
      declarations: [at("128px", '<img className="w-32" />'), at("50vw")],
      registry: { "src/components/Hero.tsx :: 50vw": { exempt: "a gallery" } },
      missing: [],
    });
    expect({ problems, derived, exempt }).toEqual({ problems: [], derived: 1, exempt: 1 });
  });
});
