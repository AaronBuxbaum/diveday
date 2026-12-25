// @vitest-environment node

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { signInAtFakeGate, signOutAtFakeGate } from "@/test/fake-session";
import "@/test/harness";
import { z } from "zod";
import { SENTINEL_DB } from "@/test/sentinel-db";
import { redirectedTo } from "@/test/staff-session";

const mocks = vi.hoisted(() => ({
  shopByIdCached: vi.fn<() => Promise<{ id: string; timezone: string } | null>>(async () => ({
    id: "shop-1",
    timezone: "Pacific/Guam",
  })),
}));

vi.mock("@/db/shop-setup/shops", () => ({ shopByIdCached: mocks.shopByIdCached }));

const { actionContext, declarationOf, defineAction, defineAnswer, land, reasonNotice } =
  await import("./server-action");
type ActionGate = import("./server-action").ActionGate;

const SHOP = { shopId: "shop-1", shopSlug: "reef life", personId: "person-1" };
const allow = vi.fn(async () => true);
const deny = vi.fn(async () => false);
const GATE_OPEN: ActionGate = {
  allow,
  refusal: { notice: "not-authorized", landing: ["settings"] },
};
const GATE_SHUT: ActionGate = { allow: deny, refusal: { notice: "settings-not-authorized" } };

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  signInAtFakeGate("owner", {
    personId: SHOP.personId,
    shop: { id: SHOP.shopId, slug: SHOP.shopSlug },
  });
});

describe("defineAction", () => {
  it("hands off off-site without revalidating a page of ours", async () => {
    const action = defineAction({
      gate: "staff",
      run: async () => land("https://checkout.example/session?id=1"),
    });

    expect(await redirectedTo(() => action(form({})))).toBe(
      "https://checkout.example/session?id=1",
    );
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("lands where run says, with the notice and extras, revalidating the pathname", async () => {
    const run = vi.fn(
      async ({ path }: { path: (...s: string[]) => string }, input: { n: string }) =>
        land(`${path("settings")}#units`, "units-saved", { extra: { saved: input.n } }),
    );
    const action = defineAction({ gate: "staff", input: z.object({ n: z.string() }), run });

    const to = await redirectedTo(() => action(form({ n: "units" })));

    expect(to).toBe("/shop/reef%20life/settings?notice=units-saved&saved=units#units");
    expect(revalidatePath).toHaveBeenCalledWith("/shop/reef%20life/settings");
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ shopId: "shop-1", personId: "person-1", db: SENTINEL_DB }),
      { n: "units" },
      undefined,
    );
  });

  it("builds every path from the session's shop, never from anything posted", async () => {
    const action = defineAction({
      gate: "staff",
      input: z.object({ shopSlug: z.string() }),
      run: async ({ path }) => land(path("settings"), "saved"),
    });

    const to = await redirectedTo(() => action(form({ shopSlug: "../other-shop" })));

    expect(to).toBe("/shop/reef%20life/settings?notice=saved");
  });

  it("asks every gate in order before reading the form, and a refusal runs nothing", async () => {
    const run = vi.fn(async () => land("/x", "saved"));
    const action = defineAction({
      gate: [GATE_OPEN, GATE_SHUT, GATE_OPEN],
      input: z.object({ n: z.string() }),
      run,
    });

    // No `n`: the schema would refuse, so landing on the gate's refusal proves
    // the gates ran first.
    const to = await redirectedTo(() => action(form({})));

    expect(to).toBe("/shop/reef%20life?notice=settings-not-authorized");
    expect(allow).toHaveBeenCalledTimes(1);
    expect(allow).toHaveBeenCalledWith(SENTINEL_DB, "shop-1", "person-1");
    expect(deny).toHaveBeenCalledTimes(1);
    expect(run).not.toHaveBeenCalled();
  });

  it("lands a refused gate on its own landing under this shop", async () => {
    const shut: ActionGate = {
      allow: deny,
      refusal: { notice: "not-authorized", landing: ["settings"] },
    };
    const action = defineAction({ gate: [shut], run: async () => land("/x", "saved") });

    expect(await redirectedTo(() => action(form({})))).toBe(
      "/shop/reef%20life/settings?notice=not-authorized",
    );
    expect(revalidatePath).toHaveBeenCalledWith("/shop/reef%20life/settings");
  });

  it("lands a quiet gate on its page with no notice", async () => {
    const off: ActionGate = { allow: deny, refusal: { landing: ["gear"] } };
    const action = defineAction({ gate: [off], run: async () => land("/x", "saved") });

    expect(await redirectedTo(() => action())).toBe("/shop/reef%20life/gear");
  });

  it("refuses a staffer the session gate refuses before any gate or read", async () => {
    signOutAtFakeGate();
    const run = vi.fn(async () => land("/x", "saved"));
    const action = defineAction({ gate: [GATE_OPEN], run });

    expect(await redirectedTo(() => action(form({})))).toBe("/sign-in");
    expect(allow).not.toHaveBeenCalled();
    expect(getDb).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it("lands a refused form on `invalid` when the declaration has one", async () => {
    const run = vi.fn(async () => land("/x", "saved"));
    const action = defineAction({
      gate: "staff",
      input: z.object({ email: z.email() }),
      invalid: ({ path }) => land(path("settings"), "contact-invalid", { extra: { saved: "c" } }),
      run,
    });

    expect(await redirectedTo(() => action(form({ email: "nope" })))).toBe(
      "/shop/reef%20life/settings?notice=contact-invalid&saved=c",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("tells `invalid` which fields refused and what was posted", async () => {
    const action = defineAction({
      gate: "staff",
      input: z.object({ id: z.string(), on: z.iso.date() }),
      invalid: ({ path }, { fields, form }) =>
        land(path("gear", String(form.get("id"))), fields[0] === "on" ? "invalid-date" : "invalid"),
      run: async () => land("/x", "saved"),
    });

    expect(await redirectedTo(() => action(form({ id: "u1", on: "soon" })))).toBe(
      "/shop/reef%20life/gear/u1?notice=invalid-date",
    );
  });

  it("throws on a refused form when the declaration has no `invalid`, as readForm does", async () => {
    const action = defineAction({
      gate: "staff",
      input: z.object({ n: z.string() }),
      run: async () => land("/x", "saved"),
    });

    await expect(action(form({}))).rejects.toThrow("form refused: n");
  });

  it("reads no field when it declares no input, and takes no form at all", async () => {
    const action = defineAction({
      gate: "staff",
      run: async ({ path }) => land(path("settings")),
    });

    expect(await redirectedTo(() => action())).toBe("/shop/reef%20life/settings");
  });

  it("revalidates the other pages a landing names", async () => {
    const action = defineAction({
      gate: "staff",
      run: async ({ path }) => land(path("settings"), "saved", { also: ["/s/reef-life"] }),
    });

    await redirectedTo(() => action());

    expect(revalidatePath).toHaveBeenCalledWith("/s/reef-life");
    expect(revalidatePath).toHaveBeenCalledWith("/shop/reef%20life/settings");
  });

  it("refuses mid-run on the gate it asks, exactly as a declared gate does", async () => {
    const write = vi.fn();
    const action = defineAction({
      gate: [GATE_OPEN],
      asks: () => GATE_SHUT,
      run: async (ctx) => {
        if (!(await ctx.allowed())) return ctx.refuse();
        write();
        return land(ctx.path("settings"), "saved");
      },
    });

    expect(await redirectedTo(() => action())).toBe(
      "/shop/reef%20life?notice=settings-not-authorized",
    );
    expect(write).not.toHaveBeenCalled();
  });

  it("refuses on the page the action names, with the gate's own notice", async () => {
    const action = defineAction({
      gate: "staff",
      asks: () => GATE_SHUT,
      run: async (ctx) => ctx.refuse(`${ctx.path("orders", "o-1")}?view=lines`),
    });

    expect(await redirectedTo(() => action())).toBe(
      "/shop/reef%20life/orders/o-1?view=lines&notice=settings-not-authorized",
    );
    expect(revalidatePath).toHaveBeenCalledWith("/shop/reef%20life/orders/o-1");
  });

  it("carries the form a refusal belongs to beside the gate's own notice", async () => {
    const action = defineAction({
      gate: "staff",
      asks: () => GATE_SHUT,
      run: async (ctx) => ctx.refuse(`${ctx.path("divers", "p-1")}#fit`, { form: "fit" }),
    });

    expect(await redirectedTo(() => action())).toBe(
      "/shop/reef%20life/divers/p-1?notice=settings-not-authorized&form=fit#fit",
    );
  });

  it("weighs each gate it declares by name", async () => {
    const weighsEach = { payments: GATE_OPEN, team: GATE_SHUT };
    const action = defineAnswer({
      gate: "staff",
      weighsEach,
      run: async (ctx) => [await ctx.allows("payments"), await ctx.allows("team")],
    });

    expect(await action()).toEqual([true, false]);
    expect(declarationOf(action)?.weighsEach).toBe(weighsEach);
  });

  it("weighs a gate without refusing on it", async () => {
    const action = defineAction({
      gate: "staff",
      weighs: () => GATE_SHUT,
      run: async (ctx) => land(ctx.path("settings"), (await ctx.allowed()) ? "saved" : "queued"),
    });

    expect(await redirectedTo(() => action())).toBe("/shop/reef%20life/settings?notice=queued");
    expect(deny).toHaveBeenCalledWith(SENTINEL_DB, "shop-1", "person-1");
  });

  it("asks the gate the bound value names", async () => {
    const asks = vi.fn(() => GATE_OPEN);
    const action = defineAction({
      gate: "staff",
      bound: z.string(),
      asks,
      run: async (ctx, _input, id) =>
        land(ctx.path("trips", id), (await ctx.allowed()) ? "saved" : "x"),
    });

    expect(await redirectedTo(() => action("t-1"))).toBe(
      "/shop/reef%20life/trips/t-1?notice=saved",
    );
    expect(asks).toHaveBeenCalledWith("t-1");
  });

  it("keeps what it declared, for a test to compare against a written table", () => {
    const asks = () => GATE_SHUT;
    const weighs = () => GATE_OPEN;
    const gate = [GATE_OPEN] as const;
    const asking = defineAction({ gate, asks, run: async (ctx) => land(ctx.path()) });
    const answering = defineAnswer({ gate: "staff", weighs, run: async () => 1 });

    expect(declarationOf(asking)).toEqual({ gate, asks, weighs: undefined });
    expect(declarationOf(asking)?.asks).toBe(asks);
    expect(declarationOf(answering)?.weighs).toBe(weighs);
    expect(declarationOf(answering)?.gate).toBe("staff");
    expect(declarationOf(() => undefined)).toBeUndefined();
  });
});

describe("a bound value", () => {
  const ids = z.object({ tripId: z.uuid() });
  const TRIP = "0b7e8a3c-6f1d-4c2a-9d5e-1a2b3c4d5e6f";

  it("hands `run` the value the page bound, after the gates", async () => {
    const run = vi.fn(async ({ path }, _input, { tripId }: { tripId: string }) =>
      land(path("trips", tripId), "saved"),
    );
    const action = defineAction({ gate: [GATE_OPEN], bound: ids, run });

    expect(await redirectedTo(() => action({ tripId: TRIP }, form({})))).toBe(
      `/shop/reef%20life/trips/${TRIP}?notice=saved`,
    );
    expect(allow).toHaveBeenCalledTimes(1);
  });

  it("answers a bound value the schema refuses with a 404, before reading the form", async () => {
    const run = vi.fn(async () => land("/x", "saved"));
    const action = defineAction({
      gate: "staff",
      bound: ids,
      input: z.object({ n: z.string() }),
      run,
    });

    await expect(action({ tripId: "../other" }, form({}))).rejects.toThrow("NOT_FOUND");
    expect(run).not.toHaveBeenCalled();
  });

  it("asks the gates before the bound value, so a refused staffer learns nothing of it", async () => {
    const action = defineAction({ gate: [GATE_SHUT], bound: ids, run: async () => land("/x") });

    expect(await redirectedTo(() => action({ tripId: "nope" }))).toBe(
      "/shop/reef%20life?notice=settings-not-authorized",
    );
  });

  it("lands a gate that reads the bound value back where the value names", async () => {
    const run = vi.fn(async () => land("/x"));
    const action = defineAction({
      gate: ({ tripId }) => [{ allow: deny, refusal: { landing: ["trips", tripId] } }],
      bound: ids,
      run,
    });

    expect(await redirectedTo(() => action({ tripId: TRIP }))).toBe(
      `/shop/reef%20life/trips/${TRIP}`,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("answers a refused bound value with a 404 before a gate that reads it", async () => {
    const action = defineAction({
      gate: () => [GATE_OPEN],
      bound: ids,
      run: async () => land("/x"),
    });

    await expect(action({ tripId: "nope" })).rejects.toThrow("NOT_FOUND");
    expect(allow).not.toHaveBeenCalled();
    expect(requireStaffSession).toHaveBeenCalledTimes(1);
  });
});

describe("defineAnswer", () => {
  type Answer = { ok: true; n: string } | { ok: false } | null;

  it("answers in place under useActionState, reading the form after the previous answer", async () => {
    const action = defineAnswer({
      gate: "staff",
      takes: "state",
      input: z.object({ n: z.string() }),
      invalid: (): Answer => ({ ok: false }),
      run: async ({ revalidate, path }, { n }): Promise<Answer> => {
        revalidate(path("trips"), "layout");
        return { ok: true, n };
      },
    });

    expect(await action(null, form({ n: "7" }))).toEqual({ ok: true, n: "7" });
    expect(revalidatePath).toHaveBeenCalledWith("/shop/reef%20life/trips", "layout");
    expect(await action(null, form({}))).toEqual({ ok: false });
  });

  it("takes the bound value first and the form last", async () => {
    const action = defineAnswer({
      gate: "staff",
      bound: z.object({ seat: z.string() }),
      takes: "state",
      input: z.object({ n: z.string() }),
      run: async (_ctx, { n }, { seat }) => `${seat}:${n}`,
    });

    expect(await action({ seat: "a" }, "previous", form({ n: "1" }))).toBe("a:1");
  });

  it("reads a plain call's arguments after the bound value through a tuple", async () => {
    const action = defineAnswer({
      gate: "staff",
      bound: z.string(),
      takes: "args",
      input: z.tuple([z.string().max(3), z.number().optional()]),
      invalid: (_ctx, { fields }) => `refused ${fields.join(",")}`,
      run: async (_ctx, [text, n = 0], seat) => `${seat}:${text}:${n}`,
    });

    expect(await action("a", "abc", 2)).toBe("a:abc:2");
    expect(await action("a", "abc")).toBe("a:abc:0");
    expect(await action("a", "abcd")).toBe("refused 0");
  });

  it("marks nothing stale when run refuses by throwing", async () => {
    const action = defineAnswer({
      gate: "staff",
      run: async ({ revalidate }) => {
        revalidate("/shop/reef%20life/trips");
        throw new Error("NOT_FOUND");
      },
    });

    await expect(action()).rejects.toThrow("NOT_FOUND");
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("refuses through the gates exactly as a landing action does", async () => {
    const run = vi.fn(async () => "never");
    const action = defineAnswer({ gate: [GATE_SHUT], run });

    expect(await redirectedTo(() => action())).toBe(
      "/shop/reef%20life?notice=settings-not-authorized",
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("reads the session's own shop row once asked, and a missing row is a 404", async () => {
    const action = defineAnswer({
      gate: "staff",
      run: async ({ shop }) => (await shop()).timezone,
    });
    expect(await action()).toBe("Pacific/Guam");

    mocks.shopByIdCached.mockResolvedValueOnce(null);
    await expect(action()).rejects.toThrow("NOT_FOUND");
  });
});

describe("actionContext", () => {
  it("resolves the session's shop once every gate passes", async () => {
    const ctx = await actionContext([GATE_OPEN]);

    expect(ctx).toMatchObject({ shopId: "shop-1", personId: "person-1", shopSlug: "reef life" });
    expect(ctx.path("settings", "rentals")).toBe("/shop/reef%20life/settings/rentals");
  });

  it("throws the refusal of the first gate that fails", async () => {
    expect(await redirectedTo(() => actionContext([GATE_SHUT]))).toBe(
      "/shop/reef%20life?notice=settings-not-authorized",
    );
  });
});

describe("reasonNotice", () => {
  it("lands a domain reason in its kebab spelling", () => {
    const reason: "already_checked_out" | "not_found" = "already_checked_out";
    expect(land("/x", reasonNotice(reason)).notice).toBe("already-checked-out");
  });
});

describe("land", () => {
  it("holds a code to its one kebab spelling at compile time", () => {
    // @ts-expect-error snake_case is not a notice code's spelling
    land("/x", "rentals_saved");
    // @ts-expect-error upper case is not either
    land("/x", "Rentals-Saved");
    expect(land("/x", "rentals-saved")).toEqual({
      path: "/x",
      notice: "rentals-saved",
      extra: undefined,
      also: undefined,
    });
  });
});

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(SENTINEL_DB);
});

describe("an answer that says what a failure answers", () => {
  const TRIP = "00000000-0000-4000-8000-0000000000aa";
  const errors = vi.spyOn(console, "error");
  const failing = (run: () => Promise<string>, gate: "staff" | [ActionGate] = "staff") =>
    defineAnswer({
      gate,
      bound: z.object({ tripId: z.string() }),
      failed: { action: "roll_call", severity: "safety", answer: () => "try again" },
      run,
    });
  const broken = async () => Promise.reject(new Error("Ana Reyes"));

  beforeEach(() => {
    errors.mockReset().mockImplementation(() => {});
  });

  it("answers it at once and records the action, shop and trip, never the error's words", async () => {
    defineAnswer({
      gate: "staff",
      // @ts-expect-error what broke `run` may be the database, so the answer cannot be a promise
      failed: { action: "roll_call", answer: async () => "try again" },
      run: async () => "saved",
    });

    await expect(failing(broken)({ tripId: TRIP })).resolves.toBe("try again");
    expect(errors).toHaveBeenCalledOnce();
    const line = String(errors.mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      event: "safety_action.failed",
      action: "roll_call",
      shopId: SHOP.shopId,
      tripId: TRIP,
      errorName: "Error",
    });
    expect(line).not.toContain("Ana");
  });

  it("logs no trip id the browser made up", async () => {
    await failing(broken)({ tripId: "Ana Reyes" });
    expect(JSON.parse(String(errors.mock.calls[0]?.[0]))).not.toHaveProperty("tripId");
  });

  it("lets run's redirect and a gate's refusal through, unrecorded", async () => {
    const leaving = failing(async () => redirect("/shop/reef"));
    expect(await redirectedTo(() => leaving({ tripId: TRIP }))).toBe("/shop/reef");
    const shut = failing(broken, [GATE_SHUT]);
    expect(await redirectedTo(() => shut({ tripId: TRIP }))).toContain("settings-not-authorized");
    expect(errors).not.toHaveBeenCalled();
  });

  it("still throws where the declaration names no failure", async () => {
    const action = defineAnswer({ gate: "staff", run: broken });
    await expect(action()).rejects.toThrow("Ana Reyes");
  });
});
