import { afterEach, describe, expect, it, vi } from "vitest";
import { type Environment, liveEnvironment, readEnv } from "./env";

describe("readEnv", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads a registered key from the live environment", () => {
    vi.stubEnv("CRON_SECRET", "s3cret");
    expect(readEnv("CRON_SECRET")).toBe("s3cret");
    expect(liveEnvironment().CRON_SECRET).toBe("s3cret");
  });

  it("refuses a key the registry does not hold, a runtime switch, or a built name", () => {
    const suffix = "SECRET" as string;
    // @ts-expect-error a key with no row in config/env-registry.mjs
    expect(readEnv("NOT_IN_THE_REGISTRY")).toBeUndefined();
    // @ts-expect-error runtimeMode() answers for the e2e harness switch
    readEnv("DIVEDAY_E2E");
    // @ts-expect-error runtimeMode() answers for the frozen clock
    readEnv("DIVEDAY_CLOCK");
    // @ts-expect-error a registered prefix mixed with a runtime string widens to string
    readEnv(`CRON_${suffix}`);
  });

  it("refuses an unregistered key read off an Environment", () => {
    const env: Environment = { CRON_SECRET: "s3cret" };
    // @ts-expect-error a key with no row in config/env-registry.mjs
    expect(env.NOT_IN_THE_REGISTRY).toBeUndefined();
    const key = "CRON_SECRET" as string;
    // @ts-expect-error an Environment is indexed only by a registered key
    expect(env[key]).toBe("s3cret");
  });
});
