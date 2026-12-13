import { describe, expect, it } from "vitest";

import { violationFor } from "./guard-bash.mjs";

const scripts = new Set(["test", "check", "e2e", "visual"]);

describe("the whole suite, redirected to a file", () => {
  it("is still the whole suite: a redirect target is not a file to focus on", () => {
    expect(violationFor("pnpm test > /tmp/out.txt 2>&1", scripts)).toMatch(/whole suite/);
    expect(violationFor("pnpm e2e >/tmp/e2e.log 2>&1", scripts)).toMatch(/pnpm e2e <spec>/);
    expect(violationFor("pnpm check >> ../check.log", scripts)).toMatch(/check:repo/);
    expect(violationFor("pnpm test > /tmp/out.txt 2>&1", scripts)).toMatch(
      /DIVEDAY_ALLOW_WHOLE_SUITE=1/,
    );
  });

  it("leaves a focused run and the deliberate override alone", () => {
    expect(violationFor("pnpm test scripts/guard-bash.test.mjs > /tmp/out.txt 2>&1", scripts)).toBe(
      null,
    );
    expect(violationFor("DIVEDAY_ALLOW_WHOLE_SUITE=1 pnpm test > /tmp/out.txt 2>&1", scripts)).toBe(
      null,
    );
  });
});
