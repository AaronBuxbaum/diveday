// source-read-ok: `server-only` is an empty module under Vitest and fails only a browser bundle, so its import is visible only in the source.
// A module that holds a secret or a server-only SDK opens with import "server-only", so a browser bundle that reaches it fails the build.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SERVER_ONLY_MODULES = [
  "src/features/after-the-dive/logbook-connections/index.ts",
  "src/features/messages/phone-line-type.ts",
  "src/features/money/payments/webhook.ts",
  "src/lib/after-the-dive/computer-import/index.ts",
  "src/lib/money/payments/stripe-client.ts",
  "src/lib/money/payments/stripe-keys.ts",
];

const MARKER = 'import "server-only";';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.includes(".test.") ? [full] : [];
  });
}

describe("the modules a browser bundle must never reach", () => {
  it.each(SERVER_ONLY_MODULES)("%s opens with the server-only marker", (file) => {
    const [first] = readFileSync(path.join(process.cwd(), file), "utf8")
      .split("\n")
      .filter((line) => line.trim() !== "");
    expect(first).toBe(MARKER);
  });

  it("are exactly the modules that carry the marker", () => {
    const marked = sourceFiles(path.join(process.cwd(), "src"))
      .filter((file) => readFileSync(file, "utf8").includes(MARKER))
      .map((file) => path.relative(process.cwd(), file))
      .sort();
    expect(marked).toEqual(SERVER_ONLY_MODULES);
  });
});
