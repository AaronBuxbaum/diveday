import { describe, expect, it } from "vitest";

import { runGuard } from "./guard-fixture.mjs";

// The guard reads two named files and walks three trees; each must exist.
const tree = (files) => ({
  "README.md": "# DiveDay\n",
  "AGENTS.md": "# Agents\n",
  "CLAUDE.md": "# Claude\n",
  ".agents/skills/": "",
  "docs/": "",
  ".claude/skills/": "",
  ".claude/rules/": "",
  ...files,
});
const run = (files) => runGuard("check-doc-links.mjs", tree(files));

describe("check-doc-links", () => {
  it("passes a relative link to a file that exists, and counts a verified anchor", () => {
    const result = run({
      "docs/a.md": "See [b](b.md) and [its part](sub/c.md#the-part).\n",
      "docs/b.md": "# B\n",
      "docs/sub/c.md": "# C\n\n## The part\n",
    });
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      "6 Markdown files have valid internal links (1 with a verified",
    );
  });

  it("refuses a link to a file that is not there, from the file that carries it", () => {
    const result = run({ "AGENTS.md": "[gone](docs/gone.md)\n" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("AGENTS.md: docs/gone.md -> docs/gone.md");
  });

  it("refuses an anchor no heading in the target makes", () => {
    const { stderr } = run({
      "docs/a.md": "[x](b.md#nowhere)\n",
      "docs/b.md": "# B\n\n## Somewhere\n",
    });
    expect(stderr).toContain('docs/a.md: b.md#nowhere -> no heading "#nowhere" in docs/b.md');
  });

  it("slugs a heading the way GitHub does — code, links and emphasis stripped", () => {
    expect(
      run({
        "docs/a.md": "[x](b.md#the-pnpm-check-guard-and-its-why) [y](b.md#explicit)\n",
        "docs/b.md":
          '# B\n\n## The `pnpm check` guard, and [its](x.md) *why*\n\n<a id="explicit"></a>\n',
        "docs/x.md": "# X\n",
      }).status,
    ).toBe(0);
  });

  it("does not read a heading inside a fenced block as an anchor", () => {
    const { stderr } = run({
      "docs/a.md": "[x](b.md#fenced)\n",
      "docs/b.md": "# B\n\n```md\n## Fenced\n```\n",
    });
    expect(stderr).toContain('no heading "#fenced"');
  });

  it("leaves external links, mail links, images and same-file fragments alone", () => {
    expect(
      run({
        "docs/a.md":
          "[w](https://example.com/x.md) [m](mailto:a@b.c) ![i](missing.png) [f](#local)\n",
      }).status,
    ).toBe(0);
  });

  it("walks the skills and rules too", () => {
    const { stderr } = run({ ".claude/rules/db.md": "[gone](../../docs/nope.md)\n" });
    expect(stderr).toContain(".claude/rules/db.md: ../../docs/nope.md -> docs/nope.md");
  });
});

it("checks canonical non-Claude skill links and ignores fenced examples", () => {
  expect(run({ ".agents/skills/demo/SKILL.md": "[missing](absent.md)" }).status).toBe(1);
  expect(
    run({ ".agents/skills/demo/SKILL.md": "```markdown\n[example](absent.md)\n```\n" }).status,
  ).toBe(0);
});

describe("backticked code paths", () => {
  it("refuses a living doc naming a src, scripts or e2e path that is not in the tree", () => {
    const { status, stderr } = run({ "docs/a.md": "Computed in `src/lib/sky.ts`.\n" });
    expect(status).toBe(1);
    expect(stderr).toContain("docs/a.md: `src/lib/sky.ts` is not in the tree");
  });

  it("accepts a path that exists, by module name, with a line, or in a route group", () => {
    expect(
      run({
        "docs/a.md":
          "See `src/lib/a.ts:12`, `src/lib/a`, `scripts/x.mjs#main` and `src/app/(token)`.\n",
        "src/lib/a.ts": "",
        "scripts/x.mjs": "",
        "src/app/(token)/page.tsx": "",
      }).status,
    ).toBe(0);
  });

  it("leaves alone records of a moment, patterns, fenced examples and gitignored output", () => {
    expect(
      run({
        "docs/architecture/decisions/20260101-x.md": "`src/gone.ts`\n",
        "docs/product/archive/old.md": "`src/gone.ts`\n",
        "docs/a.md":
          "`e2e/<flow>.spec.ts`, `src/**/*.ts`, `e2e/screenshots/x.png`\n\n```\n`src/gone.ts`\n```\n",
        ".gitignore": "/e2e/screenshots/\n",
      }).status,
    ).toBe(0);
  });
});

describe("a worker's build spec saved in docs/", () => {
  const spec =
    "# Layer: goal\n\n## Goal\nx\n\n## Files owned\nx\n\n## Done when\nx\n\n## Hand back\nx\n";

  it("refuses a docs file carrying the spec template's headings", () => {
    const result = run({ "docs/product/features/layer-two.md": spec });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("docs/product/features/layer-two.md: a worker's build spec");
  });

  it("leaves the template itself and a doc with only one of the headings alone", () => {
    expect(run({ "docs/agents/spec-template.md": spec }).status).toBe(0);
    expect(run({ "docs/a.md": "# A\n\n## Done when\nx\n" }).status).toBe(0);
  });
});

describe("a follow-up list kept in docs/", () => {
  it("refuses a Follow-ups, TODO or Open questions section and names the issue door", () => {
    for (const heading of ["## Follow-ups", "### Follow-up", "## TODO", "## Open questions"]) {
      const result = run({ "docs/architecture/decisions/x.md": `# X\n\n${heading}\n\n- later\n` });
      expect(result.status, heading).toBe(1);
      expect(result.stderr).toContain("file-follow-up.mjs");
    }
  });

  it("leaves a heading that only starts with the words alone", () => {
    expect(run({ "docs/a.md": "# A\n\n## Follow-up and channel\nx\n" }).status).toBe(0);
  });
});
