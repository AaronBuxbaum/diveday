import { globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const infraFiles = globSync("infra/**/*.{ts,mjs,js}", { cwd: root }).filter(
  (file) => !/(^|\/)(node_modules|cdk\.out)\//.test(file),
);
const deployed = [
  ...infraFiles,
  "config/env-registry.mjs",
  "scripts/render-env-example.mjs",
  ".env.example",
];

it("keeps the text a deploy carries plain ASCII (ADR 20260812-diff-role-assumes-file-publishing-role)", () => {
  const offenders = deployed.flatMap((file) =>
    readFileSync(root + file, "utf8")
      .split("\n")
      .flatMap((line, index) => (/[^\t\n\x20-\x7E]/.test(line) ? [`${file}:${index + 1}`] : [])),
  );
  expect(infraFiles.length).toBeGreaterThan(0);
  expect(offenders).toEqual([]);
});
