// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { redirectedTo } from "@/test/staff-session";

const mocks = vi.hoisted(() => ({ revalidatePath: vi.fn(), allowed: true }));

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: async () => "203.0.113.9" }));
vi.mock("@/lib/platform/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: mocks.allowed }),
  rateLimitKey: (...parts: string[]) => parts.join(":"),
}));

const { defineTokenAction, defineTokenAnswer, go, leave, throttledLinkDoor } = await import(
  "./token-action"
);
type TokenDoor<Opened> = import("./token-action").TokenDoor<z.ZodString, Opened>;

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
    expect(open).toHaveBeenCalledWith("live");
    expect(run).toHaveBeenCalledWith(
      { bookingId: "booking-1", token: "live" },
      { n: "fit" },
      expect.objectContaining({ bound: "live" }),
    );
    expect(mocks.revalidatePath.mock.calls.map(([path]) => path).sort()).toEqual([
      "/ready/live",
      "/recap/live",
    ]);
  });

  it("lands a closed door's refusal, revalidating nothing and running nothing", async () => {
    const run = vi.fn(async () => go("/never"));
    const action = defineTokenAction({ door, run });

    expect(await redirectedTo(() => action("dead", form({})))).toBe("/ready/dead?error=rate");
    expect(run).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("answers a bound value the schema refuses with a 404 before opening anything", async () => {
    const action = defineTokenAction({ door, run: async () => go("/never") });

    await expect((action as unknown as (bound: unknown) => Promise<never>)(42)).rejects.toThrow(
      "NOT_FOUND",
    );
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
    ).rejects.toThrow("NOT_FOUND");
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
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/a");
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
    mocks.allowed = true;
    expect(await redirectedTo(() => action("abc"))).toBe("/link/abc?done=1");
  });

  it("lands an address over its budget on the page's refusal, running nothing", async () => {
    mocks.allowed = false;
    expect(await redirectedTo(() => action("abc"))).toBe("/link/abc?error=rate");
    mocks.allowed = true;
  });
});
