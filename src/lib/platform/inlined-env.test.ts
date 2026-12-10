import { afterEach, describe, expect, it, vi } from "vitest";
import { type InlinedKey, inlinedEnvironment } from "./inlined-env";

describe("inlinedEnvironment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads each key from its own name", () => {
    const keys = Object.keys(inlinedEnvironment) as InlinedKey[];
    for (const key of keys) vi.stubEnv(key, `value of ${key}`);
    for (const key of keys) expect(inlinedEnvironment[key]).toBe(`value of ${key}`);
    expect(keys).toContain("NEXT_PUBLIC_SENTRY_DSN");
  });
});
