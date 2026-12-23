// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { checkRateLimit, refuseRateLimit } from "@/test/fake-rate-limit";
import { CALLER_IP } from "@/test/fake-request-ip";
import { redirectedTo } from "@/test/harness";
import { definePublicAction, definePublicAnswer } from "./public-action";
import { go } from "./token-action";

const config = RATE_LIMITS.signInByIp;
const input = z.object({ email: z.email() });

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

const BY_ADDRESS = rateLimitKey("by-address", CALLER_IP);
const BY_EMAIL = rateLimitKey("by-email", "a@b.co");

const run = vi.fn(async ({ email }: { email: string }) => go(`/done?${email}`));
const action = definePublicAction({
  input,
  invalid: ({ fields }) => go(`/refused?${fields}`),
  limits: [
    { bucket: "by-address", config, per: "address" },
    { bucket: "by-email", config, per: ({ email }) => email },
  ],
  limited: () => go("/slow-down"),
  run,
});

beforeEach(() => {
  run.mockClear();
});

describe("definePublicAction", () => {
  it("spends every limit it names, then lands where run says", async () => {
    expect(await redirectedTo(() => action(form({ email: "a@b.co" })))).toBe("/done?a@b.co");
    expect(checkRateLimit.mock.calls).toEqual([
      [BY_ADDRESS, config],
      [BY_EMAIL, config],
    ]);
  });

  it.each([
    ["the address's limit", BY_ADDRESS],
    ["the mailbox's limit", BY_EMAIL],
  ])("runs nothing when only %s is spent", async (_name, spent) => {
    checkRateLimit.mockImplementation(async (key) => ({
      allowed: key !== spent,
      retryAfterMs: 0,
    }));
    expect(await redirectedTo(() => action(form({ email: "a@b.co" })))).toBe("/slow-down");
    expect(checkRateLimit).toHaveBeenCalledTimes(2);
    expect(run).not.toHaveBeenCalled();
  });

  it("answers refused input with invalid, after spending the address's limit", async () => {
    expect(await redirectedTo(() => action(form({ email: "nobody" })))).toBe("/refused?email");
    expect(checkRateLimit).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
    refuseRateLimit();
    expect(await redirectedTo(() => action(form({ email: "nobody" })))).toBe("/slow-down");
  });

  it("throws on refused input no answer was declared for", async () => {
    const strict = definePublicAction({ input, limits: "nothing-to-guard", run });
    await expect(strict()).rejects.toThrow("form refused: email");
    expect(run).not.toHaveBeenCalled();
  });

  it("spends nothing of its own when the auth endpoint does", async () => {
    refuseRateLimit();
    const signIn = definePublicAction({ input, limits: "spent-by-auth-endpoint", run });
    expect(await redirectedTo(() => signIn(form({ email: "a@b.co" })))).toBe("/done?a@b.co");
    expect(checkRateLimit).not.toHaveBeenCalled();
  });
});

describe("definePublicAnswer", () => {
  it("reads the form under useActionState and never the previous answer", async () => {
    const ask = definePublicAnswer({
      takes: "state",
      input,
      invalid: () => "invalid",
      limits: [{ bucket: "ask", config, per: "address" }],
      limited: ({ form: typed }) => `slow down, ${typed.get("email")}`,
      run: async ({ email }) => email,
    });
    expect(await ask({ email: "forged@b.co" }, form({ email: "a@b.co" }))).toBe("a@b.co");
    expect(await ask({}, form({}))).toBe("invalid");
    refuseRateLimit();
    expect(await ask({}, form({ email: "a@b.co" }))).toBe("slow down, a@b.co");
  });

  it("parses plain arguments", async () => {
    const ask = definePublicAnswer({
      takes: "args",
      input: z.tuple([z.string()]),
      invalid: () => null,
      limits: "nothing-to-guard",
      run: async ([word]) => word,
    });
    expect(await ask("reef")).toBe("reef");
    // @ts-expect-error a number where the action takes a word
    expect(await ask(7)).toBeNull();
  });
});
