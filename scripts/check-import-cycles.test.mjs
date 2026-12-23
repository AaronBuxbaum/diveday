import { describe, expect, it } from "vitest";
import {
  BOOTSTRAP_MODULES,
  CLIENT,
  cycleGroups,
  findCycleThrough,
  importCycleProblems,
  runtimeSpecifiers,
} from "./check-import-cycles.mjs";

const bootstrapStubs = Object.fromEntries(BOOTSTRAP_MODULES.map((file) => [file, ""]));

describe("runtimeSpecifiers", () => {
  it("parses the import forms that decide evaluation order, and skips type-only and dynamic ones", () => {
    const source = [
      `import { a } from "./a";`,
      `import type { B } from "./b";`,
      `import { type C, type D } from "./c";`,
      `import { type E, f } from "./e";`,
      `export { g } from "./g";`,
      `export type { H } from "./h";`,
      `import "./side-effect";`,
      `const seed = await import("./seed");`,
      `import {\n  multi,\n  line,\n} from "@/db/multi";`,
    ].join("\n");
    expect(runtimeSpecifiers(source).sort()).toEqual(
      ["./a", "./e", "./g", "./side-effect", "@/db/multi"].sort(),
    );
  });
});

describe("findCycleThrough", () => {
  it("finds a planted cycle, and none where there is none", () => {
    const cyclic = new Map([
      ["client", ["bootstrap"]],
      ["bootstrap", ["seed"]],
      ["seed", ["helpers", "client"]],
    ]);
    expect(findCycleThrough(cyclic, "client")).toEqual(["client", "bootstrap", "seed", "client"]);
    const acyclic = new Map([
      ["client", ["bootstrap"]],
      ["bootstrap", ["seed"]],
      ["seed", ["helpers"]],
    ]);
    expect(findCycleThrough(acyclic, "client")).toBeUndefined();
  });
});

describe("cycleGroups", () => {
  it("finds each group once, a self-import included, and no module that only leads into one", () => {
    const graph = new Map([
      ["page", ["a"]],
      ["a", ["b", "leaf"]],
      ["b", ["c"]],
      ["c", ["a"]],
      ["x", ["y"]],
      ["y", ["x", "a"]],
      ["self", ["self"]],
      ["leaf", []],
    ]);
    expect(cycleGroups(graph)).toEqual([["a", "b", "c"], ["x", "y"], ["self"]]);
  });
});

describe("importCycleProblems", () => {
  it("refuses a cycle anywhere under src, naming the shortest path with its lines", () => {
    const problems = importCycleProblems({
      ...bootstrapStubs,
      [CLIENT]: "",
      "src/components/a.tsx": `import { b } from "./b";\n`,
      "src/components/b.tsx": `\nimport { c } from "@/components/c";\nimport { d } from "./d";\n`,
      "src/components/c.tsx": `import { d } from "./d";\n`,
      "src/components/d.tsx": `import { a } from "./a";\n`,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(
      "src/components/a.tsx is in an import cycle (4 modules reach each other): src/components/a.tsx:1 -> src/components/b.tsx:3 -> src/components/d.tsx:1 -> src/components/a.tsx.",
    );
  });

  it("refuses a folder's sibling that reaches back through its own index", () => {
    const problems = importCycleProblems({
      ...bootstrapStubs,
      [CLIENT]: "",
      "src/lib/store/index.ts": `export { put } from "./put";\n`,
      "src/lib/store/put.ts": `import { config } from "@/lib/store";\n`,
    });
    expect(problems).toEqual([
      expect.stringContaining(
        "src/lib/store/index.ts:1 -> src/lib/store/put.ts:1 -> src/lib/store/index.ts",
      ),
    ]);
  });

  it("leaves two modules that import only each other's types alone", () => {
    expect(
      importCycleProblems({
        ...bootstrapStubs,
        [CLIENT]: "",
        "src/lib/a.ts": `import type { B } from "./b";\n`,
        "src/lib/b.ts": `import { a } from "./a";\n`,
      }),
    ).toEqual([]);
  });

  it("refuses a cycle back into client.ts through a folder outside src/db, naming each file and line", () => {
    const [problem, ...rest] = importCycleProblems({
      ...bootstrapStubs,
      [CLIENT]: `import type { X } from "./x";\nimport { queryAll } from "./query-helpers";\n`,
      "src/db/query-helpers.ts": `import { provider } from "@/lib/money/payments";\n`,
      "src/lib/money/payments/index.ts": `export { db } from "../../../db/client";\n`,
    });
    expect(rest).toEqual([]);
    expect(problem).toContain(
      "src/db/client.ts is in an import cycle: src/db/client.ts:2 -> src/db/query-helpers.ts:1 -> src/lib/money/payments/index.ts:1 -> src/db/client.ts",
    );
    expect(problem).toContain("A dynamic `import()` hides the cycle and is not a fix.");
  });

  it("refuses a cycle through a side-effect import and a .tsx module", () => {
    const problems = importCycleProblems({
      ...bootstrapStubs,
      [CLIENT]: `import "./warm";\n`,
      "src/db/warm.tsx": `import { open } from "@/db/client";\n`,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("src/db/client.ts:1 -> src/db/warm.tsx:1 -> src/db/client.ts");
  });

  it.each(BOOTSTRAP_MODULES)("refuses %s in what loading client.ts evaluates", (module) => {
    const problems = importCycleProblems({
      ...bootstrapStubs,
      [CLIENT]: `import { boot } from "./boot";\n`,
      "src/db/boot.ts": `\nexport { seed } from "@/${module.slice("src/".length, -".ts".length)}";\n`,
    });
    expect(problems).toEqual([
      expect.stringContaining(
        `${module} is evaluated by loading src/db/client.ts: src/db/client.ts:1 -> src/db/boot.ts:2 -> ${module}`,
      ),
    ]);
  });

  it.each(BOOTSTRAP_MODULES)(
    "refuses %s when it no longer exists, so the list cannot go stale",
    (module) => {
      const sources = { ...bootstrapStubs, [CLIENT]: "" };
      delete sources[module];
      expect(importCycleProblems(sources)).toEqual([
        expect.stringContaining(`${module}: listed in BOOTSTRAP_MODULES`),
      ]);
    },
  );

  it("leaves a dynamic import, a type-only import and an acyclic graph alone", () => {
    expect(
      importCycleProblems({
        ...bootstrapStubs,
        [CLIENT]: [
          `import type { Seed } from "./seed";`,
          `import { type Db } from "./platform/dev-bootstrap";`,
          `import { queryAll } from "./query-helpers";`,
          `export async function boot() { await import("./platform/dev-bootstrap"); }`,
        ].join("\n"),
        "src/db/query-helpers.ts": `import { sql } from "drizzle-orm";\n`,
        "src/db/platform/dev-bootstrap.ts": `import { db } from "@/db/client";\n`,
      }),
    ).toEqual([]);
  });

  it("refuses a missing client.ts rather than passing on nothing", () => {
    expect(importCycleProblems({ ...bootstrapStubs })).toEqual([
      expect.stringContaining("src/db/client.ts: not found"),
    ]);
  });
});
