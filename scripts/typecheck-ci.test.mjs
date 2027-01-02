import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { e2eBuildEnv } from "./e2e-build-env.mjs";
import { typecheckCI } from "./typecheck-ci.mjs";

describe("authoritative CI type gate", () => {
  it("generates fresh route validation before checking both app and worker", () => {
    const run = vi.fn(() => ({ status: 0 }));
    expect(typecheckCI(run)).toBe(0);
    expect(run.mock.calls.map((call) => call[1])).toEqual([
      ["exec", "next", "typegen"],
      ["typecheck"],
    ]);
    for (const call of run.mock.calls) expect(call[2].env).toEqual(e2eBuildEnv());
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    expect(pkg.scripts.typecheck).toContain("tsc --noEmit -p src/worker");
    expect(readFileSync("tsconfig.json", "utf8")).toContain('".next/types/**/*.ts"');
  });

  it("runs whatever the build does, because the e2e build checks no types", () => {
    const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(workflow).toMatch(/run: node scripts\/typecheck-ci\.mjs\n/);
    expect(workflow.slice(workflow.indexOf("  ci-result:"))).toContain("- repo-safeguards");
  });

  it("holds product code to the strict compiler settings in the app and the worker", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(scripts.typecheck).toContain("pnpm typecheck:product");
    expect(scripts["typecheck:product"]).toBe("tsc --noEmit -p src");
    for (const config of ["src/tsconfig.json", "src/worker/tsconfig.json"]) {
      const text = readFileSync(config, "utf8").replace(/^\s*\/\/.*$/gm, "");
      expect(JSON.parse(text).compilerOptions).toMatchObject({
        noUncheckedIndexedAccess: true,
        noImplicitReturns: true,
        noImplicitOverride: true,
        noUnusedLocals: true,
        erasableSyntaxOnly: true,
      });
    }
  });

  it("lints product code, tests and scripts with their types, every rule an error", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(scripts.typecheck).toContain("pnpm lint:types");
    expect(scripts["lint:types"]).toBe("oxlint --type-aware src e2e scripts config infra");
    const [everything, product, ...others] = JSON.parse(
      readFileSync(".oxlintrc.json", "utf8"),
    ).overrides;
    expect(others).toEqual([]);
    expect(product.files).toEqual(["src/**/*.ts", "src/**/*.tsx"]);
    expect(everything.excludeFiles).toBeUndefined();
    expect(everything.files).toEqual([
      "src/**/*.ts",
      "src/**/*.tsx",
      "e2e/**/*.ts",
      "scripts/**/*.ts",
      "scripts/**/*.mjs",
      "config/**/*.mjs",
      "infra/**/*.ts",
    ]);
    expect(Object.keys(everything.rules)).toEqual(
      expect.arrayContaining(["typescript/await-thenable", "typescript/no-floating-promises"]),
    );
    for (const { rules } of [everything, product])
      for (const rule of Object.values(rules)) expect([rule].flat()[0]).toBe("error");
    expect(Object.keys(product.rules)).toEqual(
      expect.arrayContaining([
        "typescript/no-floating-promises",
        "typescript/no-unnecessary-condition",
        "typescript/no-unsafe-assignment",
      ]),
    );
  });

  it("checks every script a check, a hook or CI runs", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(scripts.typecheck).toContain("pnpm typecheck:scripts");
    expect(scripts["typecheck:scripts"]).toBe("tsc --noEmit -p tsconfig.scripts.json");
    const config = JSON.parse(readFileSync("tsconfig.scripts.json", "utf8"));
    expect(config.compilerOptions.checkJs).toBe(true);
    expect(config.include).toEqual(["scripts/**/*.mjs", "config/**/*.mjs"]);
    expect(config.exclude).toEqual([
      "node_modules",
      "scripts/**/*.test.mjs",
      "scripts/mutation/fixtures",
    ]);
  });

  it("checks the browser extension against Chrome's own types", () => {
    const { scripts } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(scripts.typecheck).toContain("pnpm typecheck:extension");
    expect(scripts["typecheck:extension"]).toBe("tsc --noEmit -p tsconfig.extension.json");
    const config = JSON.parse(readFileSync("tsconfig.extension.json", "utf8"));
    expect(config.compilerOptions).toMatchObject({ checkJs: true, types: ["chrome"] });
    expect(config.include).toEqual(["extension/*.js"]);
    expect(config.exclude).toEqual(["node_modules"]);
  });

  it("does not accept stale routes after generation fails", () => {
    const run = vi.fn(() => ({ status: 2 }));
    expect(typecheckCI(run)).toBe(2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("propagates application/generated-route/worker diagnostics to the mandatory gate", () => {
    const run = vi.fn().mockReturnValueOnce({ status: 0 }).mockReturnValueOnce({ status: 1 });
    expect(typecheckCI(run)).toBe(1);
    expect(readFileSync(".github/workflows/ci.yml", "utf8")).toContain(
      "run: node scripts/typecheck-ci.mjs",
    );
  });

  it("does not use a real database or remote telemetry during generation", () => {
    expect(
      e2eBuildEnv({ DATABASE_URL: "not-used", NEXT_PUBLIC_SENTRY_DSN: "not-used" }),
    ).toMatchObject({
      DIVEDAY_E2E: "1",
      DATABASE_URL: "",
      DATABASE_URL_UNPOOLED: "",
      PGLITE_DATA_DIR: "memory",
      NEXT_PUBLIC_SENTRY_DSN: "",
    });
  });
});
