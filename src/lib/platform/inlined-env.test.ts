import { afterEach, describe, expect, it, vi } from "vitest";
import { keysOf } from "@/lib/platform/typed-record";
import { inlinedEnvironment } from "./inlined-env";

describe("inlinedEnvironment", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads each key from its own name", () => {
    const keys = keysOf(inlinedEnvironment);
    for (const key of keys) vi.stubEnv(key, `value of ${key}`);
    for (const key of keys) expect(inlinedEnvironment[key]).toBe(`value of ${key}`);
    expect(keys).toContain("NEXT_PUBLIC_SENTRY_DSN");
  });
});
