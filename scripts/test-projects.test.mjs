import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as projects from "../src/test/projects.ts";
import {
  classifyTestFile,
  isSourceGuard,
  literalGlob,
  PROJECT_NAMES,
  partitionTestFiles,
} from "../src/test/projects.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
// Spelled in pieces so that this file's own source does not match the rules it
// tests: the classifier reads source text, and so does Vitest's docblock parser.
const FIXTURE = ["@", "test", "db"].join("/");
const ENV = ["@vitest", "environment"].join("-");

describe("classifyTestFile", () => {
  it("isolates a file whose fixture module opens its database when first imported", () => {
    const source = [
      'import { insertTrip } from "@/test/rows";',
      'import { countingShopContext } from "@/test/query-count";',
      'import { manifestContext } from "@/test/substrate-fixtures/db/manifests-test-fixtures";',
    ].join("\n");
    expect(classifyTestFile("src/db/boarding/reads.test.ts", source)).toBe("db");
  });

  it("sends an unregistered database fixture file to dbShared, wherever it lives", () => {
    const source = `import { seededShopContext } from "${FIXTURE}";`;
    expect(classifyTestFile("src/db/bookings/bookings.test.ts", source)).toBe("dbShared");
    expect(classifyTestFile("src/app/api/search/route.test.ts", source)).toBe("dbShared");
    expect(classifyTestFile("src/features/unregistered/store.test.ts", source)).toBe("dbShared");
    expect(
      classifyTestFile(
        "src/db/x.test.ts",
        `import { x } from "${FIXTURE.replace("db", "query-count")}";`,
      ),
    ).toBe("dbShared");
    expect(classifyTestFile("src/test/x.test.ts", ["await ", "createTestDb", "();"].join(""))).toBe(
      "dbShared",
    );
  });

  it("keeps a file that fakes its modules through a test module in its own fork", () => {
    const fixture = `import { seededShopContext } from "${FIXTURE}";`;
    for (const module of [
      "harness",
      "fake-session",
      "client-navigation",
      "fake-sign-in",
      "fake-rate-limit",
      "fake-request-ip",
      "fake-analytics",
      "fake-i18n-request",
      "fake-next-server",
      "fake-sentry",
    ]) {
      const opted = `import "${["@", "test", module].join("/")}";`;
      expect(classifyTestFile("src/db/x.test.ts", `${fixture}\n${opted}`), module).toBe("db");
      expect(classifyTestFile("src/lib/x.test.ts", opted), module).toBe("node");
      const named = `import { x } from "${["@", "test", module].join("/")}";`;
      expect(classifyTestFile("src/lib/x.test.ts", named), module).toBe("node");
    }
  });

  it("shares a worker for a relocated database file on the same terms as any other", () => {
    const source = `import { seededShopContext } from "${FIXTURE}";`;
    const moved = "src/features/bookings/availability/store.test.ts";
    expect(classifyTestFile(moved, source)).toBe("dbShared");
    expect(classifyTestFile(moved, `${source}\nvi.useFakeTimers();`)).toBe("db");
  });

  it("keeps a database file that touches process-wide state in the isolated db project", () => {
    const fixture = `import { seededShopContext } from "${FIXTURE}";\n`;
    for (const trace of [
      ["v", "i.mock('./x');"].join(""),
      ["v", "i.useFakeTimers();"].join(""),
      ["v", "i.spyOn(console, 'log');"].join(""),
      ["process", ".env.X = '1';"].join(""),
      ["global", "This.fetch = f;"].join(""),
      ["v", "i . doMock('./x');"].join(""),
      ["v", "i['stubGlobal']('fetch', f);"].join(""),
      ["import { v", "i as fake } from 'vitest'; fake.useFakeTimers();"].join(""),
      "import * as runner from 'vitest'; runner.vi.mock('./x');",
      ["process", "['env'].X = '1';"].join(""),
    ]) {
      expect(classifyTestFile("src/db/x.test.ts", fixture + trace)).toBe("db");
    }
  });

  it("sends a jsdom docblock to ui, and only a docblock", () => {
    expect(classifyTestFile("src/components/A.test.tsx", `// ${ENV} jsdom\nimport x`)).toBe("ui");
    expect(classifyTestFile("src/components/A.test.tsx", `/**\n * ${ENV} jsdom\n */`)).toBe("ui");
    expect(classifyTestFile("src/lib/a.test.ts", `const s = "${ENV} jsdom is a docblock";`)).toBe(
      "lib",
    );
  });

  it("sends a pure source-text guard to guards", () => {
    const guard = [
      `import { readFileSync } from "node:fs";`,
      `import { describe, expect, it } from "vitest";`,
      `it("reads", () => expect(readFileSync("x", "utf8")).toContain("y"));`,
    ].join("\n");
    expect(classifyTestFile("src/app/tap-highlight.test.ts", guard)).toBe("guards");
  });

  it("keeps a guard that also imports app code, mocks, or spawns out of guards", () => {
    const reads = `import { readFileSync } from "node:fs";\nconst text = readFileSync("x", "utf8");\n`;
    expect(isSourceGuard(`${reads}import { x } from "./brand";`)).toBe(false);
    expect(isSourceGuard(`${reads}import type { X } from "@/db/schema";`)).toBe(false);
    expect(isSourceGuard(`${reads}vi.mock("./x");`)).toBe(false);
    expect(isSourceGuard(`${reads}const m = await import("./route");`)).toBe(false);
    expect(isSourceGuard(`${reads}import { execFileSync } from "node:child_process";`)).toBe(false);
    expect(isSourceGuard(`import { x } from "node:path";`)).toBe(false);
    expect(isSourceGuard(`${reads}import { rule } from "@/test/stylesheet";`)).toBe(true);
    expect(isSourceGuard(`${reads}import { sourceFiles } from "@/test/source";`)).toBe(true);
  });

  it("does not mistake an import quoted in a comment or a string fixture for the file's own", () => {
    const guard = [
      `import { readFileSync } from "node:fs";`,
      "/**",
      ` * Pages that are a bare re-export (\`export { default } from "./SettingsPage"\`)`,
      " */",
      "const fixture = [",
      '  `import { a } from "./a";`,',
      '  `const seed = await import("./seed");`,',
      "];",
      `const text = readFileSync("x", "utf8");`,
    ].join("\n");
    expect(isSourceGuard(guard)).toBe(true);
  });

  it("puts src/lib in lib unless the file owns its module registry", () => {
    expect(classifyTestFile("src/lib/trips/trips.test.ts", `import { x } from "./trips";`)).toBe(
      "lib",
    );
    expect(classifyTestFile("src/lib/money/payments/a.test.ts", `import { x } from "./a";`)).toBe(
      "lib",
    );
    for (const call of ["vi.mock", "vi.doMock", "vi.resetModules", "vi.stubEnv", "vi.stubGlobal"]) {
      expect(classifyTestFile("src/lib/a.test.ts", `${call}("x");`)).toBe("node");
    }
  });

  it("sends scripts/** to scripts and everything else to node", () => {
    expect(classifyTestFile("scripts/check-copy.test.mjs", "")).toBe("scripts");
    expect(classifyTestFile("infra/test/stack.test.ts", "")).toBe("node");
    expect(classifyTestFile("src/app/actions/x.test.ts", `import { x } from "./x";`)).toBe("node");
  });
});

describe("partitionTestFiles", () => {
  it("puts every test file in this repository in exactly one project", () => {
    const groups = partitionTestFiles(ROOT);
    const all = PROJECT_NAMES.flatMap((name) => groups[name]);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain("scripts/test-projects.test.mjs");
    expect(all).toContain("src/db/bookings/bookings.test.ts");
    expect(all.some((file) => file.includes("node_modules"))).toBe(false);
    for (const name of PROJECT_NAMES) expect(groups[name].length).toBeGreaterThan(0);
  });
});

const HELPER = /^(?:import|export|\}) (?!type )[^;]*?["']@\/test\/([\w/-]+)["'];/gm;

const FAKE_IMPORTS = Object.entries(projects).filter(([name]) => name.startsWith("imports"));

function ownsModuleFakes(source) {
  return FAKE_IMPORTS.some(([, imports]) => imports(source));
}

function helperSource(name) {
  for (const extension of ["ts", "tsx"]) {
    try {
      return readFileSync(path.join(ROOT, `src/test/${name}.${extension}`), "utf8");
    } catch {}
  }
  return "";
}

function helpersReach(source, seen = new Set()) {
  return [...source.matchAll(HELPER)].some(([, name]) => {
    if (seen.has(name)) return false;
    seen.add(name);
    const helper = helperSource(name);
    return ownsModuleFakes(helper) || helpersReach(helper, seen);
  });
}

describe("a helper that fakes modules", () => {
  it("is imported only by tests that import the fake themselves, so its mocks load first", () => {
    const files = Object.values(partitionTestFiles(ROOT)).flat();
    const missing = files.filter((file) => {
      const source = readFileSync(path.join(ROOT, file), "utf8");
      return !ownsModuleFakes(source) && helpersReach(source);
    });
    expect(missing).toEqual([]);
  });
});

describe("literalGlob", () => {
  it("escapes the route-folder brackets a glob would read as a character class", () => {
    expect(literalGlob("src/app/shop/[shopSlug]/page.test.ts")).toBe(
      "src/app/shop/\\[shopSlug\\]/page.test.ts",
    );
    expect(literalGlob("src/app/(marketing)/a.test.ts")).toBe("src/app/\\(marketing\\)/a.test.ts");
  });
});
