// @vitest-environment node

import { revalidatePath } from "next/cache";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { rateLimitKey } from "@/lib/platform/rate-limit";
import { checkRateLimit, checkRateLimitFailClosed, refuseRateLimit } from "@/test/fake-rate-limit";
import { CALLER_IP } from "@/test/fake-request-ip";
import { NotFound, redirectedTo } from "@/test/harness";

import {
  type TokenDoor as Door,
  defineTokenAction,
  defineTokenAnswer,
  go,
  leave,
  publicDoor,
  throttledLinkDoor,
} from "./token-action";

type TokenDoor<Opened> = Door<z.ZodString, Opened>;

type Opened = { bookingId: string; token: string };
const open = vi.fn(async (token: string) =>
  token === "live"
    ? { ok: true as const, opened: { bookingId: "booking-1", token } }
    : { ok: false as const, landing: go(`/ready/${token}?error=rate`) },
);
const door: TokenDoor<Opened> = { bound: z.string(), open };

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => vi.clearAllMocks());

describe("defineTokenAction", () => {
  it("opens the door the bound token names, then lands where run says, revalidating what it names", async () => {
    const run = vi.fn(async (opened: Opened, input: { n: string }) =>
      go(`/ready/${opened.token}?saved=${input.n}`, { revalidate: ["/ready/live", "/recap/live"] }),
    );
    const action = defineTokenAction({ door, input: z.object({ n: z.string() }), run });

    const to = await redirectedTo(() => action("live", form({ n: "fit" })));

    expect(to).toBe("/ready/live?saved=fit");
    expect(open).toHaveBeenCalledWith("live", expect.any(FormData));
    expect(run).toHaveBeenCalledWith(
      { bookingId: "booking-1", token: "live" },
      { n: "fit" },
      expect.objectContaining({ bound: "live" }),
    );
    expect(
      vi
        .mocked(revalidatePath)
        .mock.calls.map(([path]) => path)
        .sort(),
    ).toEqual(["/ready/live", "/recap/live"]);
  });

  it("lands a closed door's refusal, revalidating nothing and running nothing", async () => {
    const run = vi.fn(async () => go("/never"));
    const action = defineTokenAction({ door, run });

    expect(await redirectedTo(() => action("dead", form({})))).toBe("/ready/dead?error=rate");
    expect(run).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("answers a bound value the schema refuses with a 404 before opening anything", async () => {
    const action = defineTokenAction({ door, run: async () => go("/never") });

    await expect(
      (action as unknown as (bound: unknown) => Promise<never>)(42),
    ).rejects.toBeInstanceOf(NotFound);
    expect(open).not.toHaveBeenCalled();
  });

  it("lands a refused bound value where the door says, when it says", async () => {
    const action = defineTokenAction({
      door: { ...door, unnamed: () => go("/") },
      run: async () => go("/never"),
    });

    expect(
      await redirectedTo(() => (action as unknown as (bound: unknown) => Promise<never>)(42)),
    ).toBe("/");
  });

  it("hands a refused form to invalid, after the door opened", async () => {
    const run = vi.fn(async () => go("/never"));
    const action = defineTokenAction({
      door,
      input: z.object({ n: z.enum(["fit"]) }),
      invalid: (opened, fields) => go(`/ready/${opened.token}?error=${fields.join(",")}`),
      run,
    });

    expect(await redirectedTo(() => action("live", form({ n: "forged" })))).toBe(
      "/ready/live?error=n",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("binds a tuple's values as their own arguments, the form after them", async () => {
    const run = vi.fn(async (opened: { token: string; drawn: string }) =>
      go(`/ready/${opened.token}?drawn=${opened.drawn}`),
    );
    const action = defineTokenAction({
      door: {
        bound: z.tuple([z.string(), z.uuid()]),
        open: async ([token, drawn]) => ({ ok: true, opened: { token, drawn } }),
      },
      run,
    });
    const drawn = "00000000-0000-4000-8000-000000000001";

    expect(await redirectedTo(() => action("live", drawn, form({})))).toBe(
      `/ready/live?drawn=${drawn}`,
    );
    await expect(
      (action as unknown as (...args: unknown[]) => Promise<never>)("live", "forged", form({})),
    ).rejects.toBeInstanceOf(NotFound);
  });

  it("throws a refused form with no invalid, as readForm does", async () => {
    const action = defineTokenAction({
      door,
      input: z.object({ n: z.enum(["fit"]) }),
      run: async () => go("/never"),
    });

    await expect(action("live", form({ n: "forged" }))).rejects.toThrow("form refused: n");
  });
});

describe("defineTokenAnswer", () => {
  it("answers in place, reading the form past useActionState's previous answer", async () => {
    const action = defineTokenAnswer({
      door,
      takes: "state",
      input: z.object({ n: z.string() }),
      run: async (opened: Opened, input) => ({ ok: true, booking: opened.bookingId, n: input.n }),
    });

    await expect(action("live", null, form({ n: "photo" }))).resolves.toEqual({
      ok: true,
      booking: "booking-1",
      n: "photo",
    });
  });

  it("answers a closed door with closed when it says, landing nowhere", async () => {
    const action = defineTokenAnswer({
      door,
      closed: (landing) => ({ ok: false, to: landing.to }),
      run: async () => ({ ok: true, to: "" }),
    });

    await expect(action("dead", form({}))).resolves.toEqual({
      ok: false,
      to: "/ready/dead?error=rate",
    });
  });

  it("lands a closed door's refusal when the answer names no closed", async () => {
    const action = defineTokenAnswer({ door, run: async () => ({ ok: true }) });

    expect(await redirectedTo(() => action("dead", form({})))).toBe("/ready/dead?error=rate");
  });
});

describe("leave", () => {
  it("lands from deep inside run, revalidating the pages its landing names", async () => {
    expect(
      await redirectedTo(async () => leave(go("/waivers/t?error=signed", { revalidate: ["/a"] }))),
    ).toBe("/waivers/t?error=signed");
    expect(revalidatePath).toHaveBeenCalledWith("/a");
  });
});

describe("publicDoor", () => {
  const config = { capacity: 1, refillPerMs: 1 };
  const run = vi.fn(async (slug: string) => `ran ${slug}`);
  const ask = defineTokenAnswer({
    door: publicDoor(z.string(), {
      limits: [
        { bucket: "by-address", config, per: "address" },
        {
          bucket: "by-email",
          config,
          per: ({ bound, form: posted }) =>
            posted.has("email") ? `${bound}:${posted.get("email")}` : null,
        },
        {
          bucket: "by-shop",
          config,
          per: ({ bound }) => bound,
          spend: "once-others-allow",
          failClosed: true,
        },
      ],
      limited: ({ bound, form: posted }) => `slow down ${bound} ${posted.get("email")}`,
    }),
    run,
  });
  const BY_ADDRESS = rateLimitKey("by-address", CALLER_IP);
  const BY_EMAIL = rateLimitKey("by-email", "reef:a@b.co");
  const BY_SHOP = rateLimitKey("by-shop", "reef");

  it("spends every limit it names, then runs", async () => {
    expect(await ask("reef", form({ email: "a@b.co" }))).toBe("ran reef");
    expect(checkRateLimit.mock.calls).toEqual([
      [BY_ADDRESS, config],
      [BY_EMAIL, config],
    ]);
    expect(checkRateLimitFailClosed.mock.calls).toEqual([[BY_SHOP, config]]);
  });

  it.each([BY_ADDRESS, BY_EMAIL])(
    "answers in place on one refusal, sparing the limit kept for allowed callers",
    async (spent) => {
      checkRateLimit.mockImplementation(async (key) => ({
        allowed: key !== spent,
        retryAfterMs: 0,
      }));
      expect(await ask("reef", form({ email: "a@b.co" }))).toBe("slow down reef a@b.co");
      expect(checkRateLimit).toHaveBeenCalledTimes(2);
      expect(checkRateLimitFailClosed).not.toHaveBeenCalled();
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("skips a limit that names nobody", async () => {
    expect(await ask("reef", form({}))).toBe("ran reef");
    expect(checkRateLimit.mock.calls).toEqual([[BY_ADDRESS, config]]);
  });

  it("lands an action over its limit where limited says", async () => {
    refuseRateLimit();
    const act = defineTokenAction({
      door: publicDoor(z.string(), {
        limits: [{ bucket: "by-address", config, per: "address" }],
        limited: ({ bound }) => go(`/s/${bound}?slow=1`),
      }),
      run: async () => go("/never"),
    });
    expect(await redirectedTo(() => act("reef"))).toBe("/s/reef?slow=1");
  });

  it("cannot be written without its limits, or a limit without its answer", () => {
    // @ts-expect-error
    expect(() => publicDoor(z.string())).toThrow();
    // @ts-expect-error
    publicDoor(z.string(), {});
    // @ts-expect-error
    publicDoor(z.string(), { limits: [{ bucket: "by-address", config, per: "address" }] });
    // @ts-expect-error
    publicDoor(z.string(), { limits: [], limited: () => null });
  });
});

describe("throttledLinkDoor", () => {
  const action = defineTokenAction({
    door: throttledLinkDoor(
      "test-link",
      { capacity: 1, refillPerMs: 1 },
      (token) => `/link/${token}?error=rate`,
    ),
    run: async (token) => go(`/link/${token}?done=1`),
  });

  it("opens as the token itself within the budget", async () => {
    expect(await redirectedTo(() => action("abc"))).toBe("/link/abc?done=1");
  });

  it("lands an address over its budget on the page's refusal, running nothing", async () => {
    refuseRateLimit();
    expect(await redirectedTo(() => action("abc"))).toBe("/link/abc?error=rate");
  });
});

describe("a link's answer that says what a failure answers", () => {
  it("answers it and records the action, with no token in the line", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const action = defineTokenAnswer({
      door,
      failed: { action: "own_photo", answer: () => "failed" },
      run: async (): Promise<string> => Promise.reject(new Error("token live")),
    });
    await expect(action("live")).resolves.toBe("failed");
    expect(errors).toHaveBeenCalledOnce();
    const line = String(errors.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({ event: "action.failed", action: "own_photo" });
    expect(line).not.toContain("live");
    errors.mockRestore();
  });
});
