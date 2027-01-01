import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readBounded, SUBPROCESS_TIMEOUTS } from "./subprocess.mjs";
import { VERCEL_CLI } from "./vercel-cli.mjs";

describe("the Vercel CLI version", () => {
  it("is the one every workflow, infrastructure step and runbook names", () => {
    const files = readBounded(
      "git",
      ["ls-files", "-z", "--", ".github", "infra", "scripts", "docs/engineering/*runbook.md"],
      { encoding: "utf8", timeoutMs: SUBPROCESS_TIMEOUTS.git },
    )
      .split("\0")
      .filter((file) => /\.(ya?ml|m?[jt]s|md)$/.test(file));
    const named = files.flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/\bvercel@\d[\w.-]*\d/g)].map(([version]) => ({
        file,
        version,
      })),
    );

    expect(named.length).toBeGreaterThan(1);
    expect(named.filter(({ version }) => version !== VERCEL_CLI)).toEqual([]);
  });
});
