import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";
import { describe, expect, it } from "vitest";
import {
  CONTRACTS,
  describeProblem,
  isElementRule,
  PRINT_BLOCK,
  printVariantProblems,
  STYLESHEET,
  stylesheetProblems,
} from "./check-stylesheet.mjs";

const REAL = readFileSync(path.join(import.meta.dirname, "..", STYLESHEET), "utf8");
const { document } = new JSDOM("<!doctype html><body></body>").window;

/** `REAL` with `from` replaced by `to`; a `from` the stylesheet no longer holds fails the test. */
function edited(from, to, css = REAL) {
  expect(css, `globals.css still holds ${JSON.stringify(from)}`).toContain(from);
  return css.replace(from, to);
}

const problemsOf = (css, rungs) =>
  stylesheetProblems(css, { document, ...(rungs ? { rungs } : {}) }).map(describeProblem);

function refusedBy(contract, css, rungs) {
  const found = problemsOf(css, rungs).filter((line) => line.includes(`[${contract}]`));
  expect(found.length, `a ${contract} refusal`).toBeGreaterThan(0);
  return found;
}

describe("the real stylesheet", () => {
  it("keeps every contract", () => {
    expect(problemsOf(REAL)).toEqual([]);
  });
});

describe("focus-ring", () => {
  const GLOBAL = ":where(a, button, input, select, textarea, summary):focus-visible {";

  it("refuses a focus outline outside any layer, naming its line", () => {
    const [line] = refusedBy(
      "focus-ring",
      `${REAL}\na:focus-visible { outline: 2px solid red; }\n`,
    );
    expect(line).toMatch(new RegExp(`^${STYLESHEET}:\\d+: \\[focus-ring\\] \`a:focus-visible\``));
  });

  it("refuses a global ring that leaves out a control", () => {
    const found = refusedBy(
      "focus-ring",
      edited(GLOBAL, ":where(a, button, input, select, textarea):focus-visible {"),
    );
    expect(found.join("\n")).toContain("does not reach `summary`");
  });

  it("refuses a global ring of another size, and no global ring at all", () => {
    refusedBy("focus-ring", edited(`${GLOBAL}\n    outline: 3px`, `${GLOBAL}\n    outline: 2px`));
    refusedBy(
      "focus-ring",
      edited(GLOBAL, ":where(a, button, input, select, textarea, summary):hover {"),
    );
  });

  it("refuses a date box ringed on another element, and utilities that are not the ring", () => {
    refusedBy(
      "focus-ring",
      edited(":where(input):focus-within:not(:focus)", ":where(select):focus-within:not(:focus)"),
    );
    refusedBy("focus-ring", edited("outline-offset: -3px;", "outline-offset: -2px;"));
    refusedBy(
      "focus-ring",
      edited("@utility focus-ring {\n  outline: 3px", "@utility focus-ring {\n  outline: 2px"),
    );
  });
});

describe("pointer-cursor", () => {
  const RULE = ':where(button:not(:disabled), summary, [role="button"])';

  it("refuses a pointer on a disabled button, and a summary left the arrow", () => {
    expect(
      refusedBy("pointer-cursor", edited(RULE, ':where(button, summary, [role="button"])')).join(
        "\n",
      ),
    ).toContain("disabled");
    expect(
      refusedBy(
        "pointer-cursor",
        edited(RULE, ':where(button:not(:disabled), [role="button"])'),
      ).join("\n"),
    ).toContain("summary");
  });

  it("refuses a stylesheet with no pointer rule in @layer base", () => {
    refusedBy("pointer-cursor", edited("{\n    cursor: pointer;", "{\n    cursor: default;"));
  });
});

describe("text-wrap", () => {
  it("refuses the shorthand beside the longhand, and a definition left out", () => {
    expect(
      refusedBy(
        "text-wrap",
        edited("text-wrap-style: pretty;", "text-wrap-style: pretty;\n    text-wrap: pretty;"),
      ).join("\n"),
    ).toContain("shorthand");
    expect(
      refusedBy(
        "text-wrap",
        edited(":where(p, li, dd, figcaption)", ":where(p, li, figcaption)"),
      ).join("\n"),
    ).toContain("<dd>");
  });

  it("refuses a stylesheet with no pretty wrap", () => {
    refusedBy("text-wrap", edited("text-wrap-style: pretty;", "text-wrap-style: auto;"));
  });
});

describe("tap-highlight", () => {
  it("refuses a reset that leaves out a text input, and no reset at all", () => {
    const tap =
      "  summary,\n  input,\n  select,\n  textarea {\n    -webkit-tap-highlight-color: transparent;";
    expect(
      refusedBy("tap-highlight", edited(tap, tap.replace("  input,\n", ""))).join("\n"),
    ).toContain("`input`");
    const none = REAL.replaceAll(
      "-webkit-tap-highlight-color: transparent",
      "-webkit-tap-highlight-color: red",
    );
    refusedBy("tap-highlight", none);
  });
});

describe("unlayered-rules", () => {
  const unlayered = CONTRACTS.find((contract) => contract.id === "unlayered-rules").find;

  it("tells global element rules from rules a surface scopes", () => {
    for (const prelude of [
      "input, select, textarea",
      "input::placeholder",
      'html:has([data-foot-bar="x"])',
      "body:has([data-x-paper])",
      "details[open]::details-content",
      "[disabled] input",
      "[aria-hidden] input",
      "[data-trip] input, textarea",
    ]) {
      expect(isElementRule(prelude), prelude).toBe(true);
    }
    for (const prelude of [
      ".boat-mode input",
      'body:has([data-x]) [data-skip-link="root"]',
      "html:has(#shop-main-content > main)",
      "[data-trip-details-paper] > div",
      "[data-x-layout] > * + *",
      "[data-x-reading] details::details-content",
    ]) {
      expect(isElementRule(prelude), prelude).toBe(false);
    }
  });

  it("refuses an element rule outside a layer, naming its line", () => {
    const [line] = refusedBy("unlayered-rules", `${REAL}\ninput { color: red; }\n`);
    expect(line).toMatch(new RegExp(`^${STYLESHEET}:\\d+: \\[unlayered-rules\\] \`input\``));
  });

  it("leaves an element rule a surface scopes, and one in @layer base", () => {
    expect(
      problemsOf(
        `${REAL}\n.boat-mode input { color: red; }\n@layer base { textarea { color: red; } }\n`,
      ),
    ).toEqual([]);
  });

  it("refuses an allowance with no reason, and one for a rule that has moved into a layer", () => {
    const css =
      "body { margin: 0; }\n@layer base { input, select, textarea { x: y; } input::placeholder, textarea::placeholder { x: y; } summary { x: y; } html[data-device-text-size] { x: y; } button, a, summary, input, select, textarea { x: y; } }";
    expect(
      unlayered(css, { allowed: { body: "The document's ground, which must beat a utility." } }),
    ).toEqual([]);
    expect(unlayered(css, { allowed: { body: "short" } }).map((p) => p.text)).toEqual([
      "UNLAYERED_ALLOWED's `body` needs a reason, in a sentence",
    ]);
    expect(
      unlayered(css, {
        allowed: {
          body: "The document's ground, which must beat a utility.",
          html: "The root, which must beat a utility too.",
        },
      }).map((p) => p.text),
    ).toEqual([
      "UNLAYERED_ALLOWED lists `html`, which is no longer an unlayered rule; delete the entry",
    ]);
  });

  it("refuses an element default missing from @layer base", () => {
    const found = refusedBy(
      "unlayered-rules",
      edited("@layer base {\n  summary {\n    user-select: none;\n  }", "@layer base {"),
    );
    expect(found.join("\n")).toContain("`summary` is missing from @layer base");
  });
});

describe("motion-tokens", () => {
  it("refuses a curve missing from @theme, a default that is not the app's, and a rung out of step", () => {
    refusedBy("motion-tokens", edited("  --ease-spring:", "  --ease-springy:"));
    refusedBy(
      "motion-tokens",
      edited(
        "--default-transition-duration: var(--motion-base)",
        "--default-transition-duration: 180ms",
      ),
    );
    refusedBy("motion-tokens", edited("--motion-base: 200ms;", "--motion-base: 210ms;"));
    refusedBy("motion-tokens", REAL, { quick: 150, base: 999, unfold: 280 });
  });

  it("refuses a hand-written duration, and a drawn moment past the ceiling", () => {
    expect(
      refusedBy("motion-tokens", `${REAL}\n.x { animation: fade-in 300ms ease; }\n`).join("\n"),
    ).toContain("where a rung belongs");
    expect(
      refusedBy(
        "motion-tokens",
        edited("animation: boat-leaves 520ms", "animation: boat-leaves 700ms"),
      ).join("\n"),
    ).toContain("ceiling");
  });

  it("leaves a paced moment past the ceiling", () => {
    expect(problemsOf(edited("animation: walk-star 520ms", "animation: walk-star 900ms"))).toEqual(
      [],
    );
  });

  it("refuses a curve in :root, a dead motion utility, and no @theme", () => {
    refusedBy("motion-tokens", edited(":root {", ":root {\n  --ease-out-soft: ease;"));
    refusedBy("motion-tokens", `${REAL}\n.card-scale-hint { transition: box-shadow 1s; }\n`);
    refusedBy("motion-tokens", REAL.replaceAll("@theme {", "@theme inline {"));
  });
});

describe("disclosure-motion", () => {
  const SHUT = "details::details-content {\n  opacity: 0;";

  it("refuses a body that moves layout, or does not fade", () => {
    refusedBy(
      "disclosure-motion",
      edited(SHUT, "details::details-content {\n  height: 0;\n  opacity: 0;"),
    );
    refusedBy("disclosure-motion", edited(SHUT, "details::details-content {\n  opacity: 1;"));
    refusedBy(
      "disclosure-motion",
      edited(
        "content-visibility var(--motion-base) allow-discrete",
        "content-visibility var(--motion-base)",
      ),
    );
  });

  it("refuses an open body left a layer, or arriving on the wrong curve", () => {
    refusedBy(
      "disclosure-motion",
      edited("  opacity: 1;\n  translate: none;", "  opacity: 1;\n  translate: 0 0;"),
    );
    refusedBy(
      "disclosure-motion",
      edited(
        "translate: none;\n  transition-timing-function: var(--ease-out-soft);",
        "translate: none;\n  transition-timing-function: ease;",
      ),
    );
  });

  it("refuses a screen rule that re-opens a disclosure, and leaves the print one", () => {
    refusedBy(
      "disclosure-motion",
      `${REAL}\n@media (min-width: 40rem) {\n  details::details-content { content-visibility: visible !important; }\n}\n`,
    );
    expect(
      problemsOf(
        `${REAL}\n@media print {\n  details::details-content { content-visibility: visible !important; }\n}\n`,
      ),
    ).toEqual([]);
  });

  it.each(["screen", "(min-width: 40rem)", "print, screen"])(
    "keeps an %s override inside the screen check's scope",
    (query) => {
      const override = "content-visibility: visible !important";
      const css = `@media ${query} {\n  details::details-content { ${override}; }\n}`;
      expect(css.replace(PRINT_BLOCK, "")).toContain(override);
    },
  );

  it("refuses a reduced-motion block that does not name the disclosure body", () => {
    refusedBy(
      "disclosure-motion",
      edited(
        "  details::details-content,\n  details[open]::details-content {\n    \x2f* accessibility",
        "  .x {\n    \x2f* accessibility",
      ),
    );
  });
});

describe("paper-face", () => {
  it("refuses exact colour, a hue on the sheet, and a strip moved onto paper", () => {
    refusedBy("paper-face", `${REAL}\n.x { print-color-adjust: exact; }\n`);
    refusedBy("paper-face", edited("--sheet-rule: #666666;", "--sheet-rule: #663366;"));
    refusedBy("paper-face", edited("--danger-tint: var(--sheet-ground);", "--danger-tint: #fee;"));
    refusedBy(
      "paper-face",
      edited(
        ".paper-sheet *,\n.paper-sheet *::before",
        ".paper-sheet > *,\n.paper-sheet *::before",
      ),
    );
  });

  it("refuses a print face for a screen", () => {
    refusedBy("paper-face", `${REAL}\n@media print {\n  :root { --primary: black; }\n}\n`);
  });

  it("refuses a page that prints its screen around a sheet", () => {
    refusedBy(
      "paper-face",
      edited("      :has(.paper-sheet-frame),\n      [data-staff", "      [data-staff"),
    );
  });

  it("refuses a sheet edge bar drawn on paper, and a critical outline that is filled", () => {
    refusedBy(
      "paper-face",
      edited("border-inline-start-width: 0;", "border-inline-start-width: 2px;"),
    );
    refusedBy(
      "paper-face",
      edited(
        ".paper-sheet [data-print-critical] {\n",
        ".paper-sheet [data-print-critical] {\n  background: var(--sheet-ground);\n",
      ),
    );
  });

  it("refuses a print: variant, naming the line", () => {
    const files = [
      ["src/components/Card.tsx", 'const a = 1;\n<div className="mt-2 print:hidden" />'],
      ["src/components/Tip.tsx", "<div className={`print:block ${x}`} />"],
      [
        "src/components/Clean.tsx",
        '<div className="hidden md:block" />\nconst word = "blueprint:x";',
      ],
    ];
    const found = printVariantProblems(files);
    expect(found).toHaveLength(2);
    expect(found[0]).toMatch(/^src\/components\/Card\.tsx:2: \[paper-face\]/);
    expect(found[1]).toMatch(/^src\/components\/Tip\.tsx:1: \[paper-face\]/);
  });
});

describe("chip-fades", () => {
  it.each([
    [
      "a fade length that is not a length",
      '@property --chip-fade-end {\n  syntax: "<length>"',
      '@property --chip-fade-end {\n  syntax: "<number>"',
    ],
    [
      "a fade that starts above none",
      "inherits: false;\n  initial-value: 0px;\n}\n\n@property --chip-fade-end",
      "inherits: false;\n  initial-value: 4px;\n}\n\n@property --chip-fade-end",
    ],
    [
      "a mask on the page's scroll",
      "chip-fade-end linear both;\n      animation-timeline: scroll(self inline)",
      "chip-fade-end linear both;\n      animation-timeline: scroll(root inline)",
    ],
    ["an end fade that never reaches none", "--chip-fade-end: 0px;", "--chip-fade-end: 2px;"],
    [
      "a start fade that begins visible",
      "--chip-fade-start: 0px;\n  }",
      "--chip-fade-start: 1rem;\n  }",
    ],
  ])("refuses %s", (_, from, to) => {
    refusedBy("chip-fades", edited(from, to));
  });

  it("refuses a row with no scroll-driven fade at all", () => {
    refusedBy("chip-fades", REAL.replaceAll(".chip-scroller", ".chip-row"));
  });
});

describe("segment-corner", () => {
  it("refuses an inset rung that moves the corner off 3px", () => {
    const [line] = refusedBy(
      "segment-corner",
      edited("--radius-inset: 0.5rem;", "--radius-inset: 0.75rem;"),
    );
    expect(line).toContain("7px");
  });

  it("refuses a second --spacing and a device-text rule that lets spacing grow", () => {
    refusedBy("segment-corner", `${REAL}\n:root { --spacing: 0.3rem; }\n`);
    refusedBy("segment-corner", edited("--spacing: min(0.25rem, 1.1vw);", "--spacing: 1.1vw;"));
  });
});

describe("table-scroll-fade", () => {
  it("refuses a screen fade off the table's own scroll, and a sheet that keeps it", () => {
    refusedBy(
      "table-scroll-fade",
      edited(
        "animation: table-scroll-fade linear both;\n    animation-timeline: scroll(self inline);",
        "animation: table-scroll-fade linear both;",
      ),
    );
    refusedBy(
      "table-scroll-fade",
      edited("  overflow: visible;\n  mask-image: none;\n", "  overflow: visible;\n"),
    );
    refusedBy(
      "table-scroll-fade",
      edited("  mask-image: none;\n  animation: none;\n", "  mask-image: none;\n"),
    );
  });
});

describe("boat-motion", () => {
  it.each([
    ["a slower boat", "boat-leaves 520ms", "boat-leaves 700ms"],
    [
      "a boat off the soft curve",
      "boat-leaves 520ms var(--ease-out-soft)",
      "boat-leaves 520ms ease-in",
    ],
  ])("refuses %s", (_, from, to) => {
    refusedBy("boat-motion", edited(from, to));
  });

  it("refuses a second drawing that moves, naming it", () => {
    const [line] = refusedBy(
      "boat-motion",
      `${REAL}\n.turtle-swims { animation: boat-leaves 300ms; }\n`,
    );
    expect(line).toContain(".turtle-swims");
  });

  it("refuses a second rule that animates the boat", () => {
    const [line] = refusedBy(
      "boat-motion",
      `${REAL}\n@media (width > 40rem) {\n  .boat-leaves { animation: boat-leaves 900ms ease-in; }\n}\n`,
    );
    expect(line).toContain("second rule");
  });

  it("leaves a boat-free animation alone", () => {
    expect(
      problemsOf(`${REAL}\n.spinner-x { animation: none; }\n`).filter((p) =>
        p.includes("[boat-motion]"),
      ),
    ).toEqual([]);
  });
});
