import { describe, expect, it, vi } from "vitest";
import { hasSailed } from "@/lib/trips/trips";
import { redirectedTo, staffSession, unreachableDb } from "@/test/staff-session";
import { counterQueuePath } from "./focus";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", () => ({ requireStaffSession: vi.fn() }));

const { getDb } = await import("@/db/client");
const { requireStaffSession } = await import("@/features/accounts/session");

const SHOP_SLUG = "blue mantis";
const TRIP_ID = "33333333-3333-4333-8333-333333333333";

const NOW = new Date("2026-08-27T18:00:00.000Z");

describe("hasSailed", () => {
  it("holds a boat open for the standing one-hour late-arrival buffer", () => {
    // Scheduled 55 minutes ago: trips run late and divers still arrive, so the
    // counter has not written it off yet (AGENTS.md's departure buffer).
    expect(hasSailed(new Date("2026-08-27T17:05:00.000Z"), NOW)).toBe(false);
    expect(hasSailed(new Date("2026-08-27T16:59:00.000Z"), NOW)).toBe(true);
  });
});

describe("counterQueuePath", () => {
  it("is the departure's own Trip page", () => {
    expect(counterQueuePath("blue-mantis", "trip-7")).toBe("/shop/blue-mantis/trips/trip-7");
  });

  it("escapes both halves", () => {
    expect(counterQueuePath("../../admin", "a b&c")).toBe("/shop/..%2F..%2Fadmin/trips/a%20b%26c");
  });
});

describe("the counter's redirects", () => {
  it("build every back-path through counterQueuePath", async () => {
    const actions = await import("./actions");
    vi.mocked(getDb).mockResolvedValue(unreachableDb("an empty form lands before any read"));
    vi.mocked(requireStaffSession).mockResolvedValue(
      staffSession({ shopId: "shop-1", shopSlug: SHOP_SLUG, personId: "person-1" }),
    );
    const landings = await Promise.all(
      Object.entries(actions).map(async ([name, action]) => [
        name,
        await redirectedTo(() =>
          (action as (tripId: string, form: FormData) => Promise<unknown>)(TRIP_ID, new FormData()),
        ),
      ]),
    );
    expect(landings.length).toBeGreaterThan(5);
    const back = `${counterQueuePath(SHOP_SLUG, TRIP_ID)}?notice=invalid`;
    expect(Object.fromEntries(landings)).toEqual(
      Object.fromEntries(landings.map(([name]) => [name, back])),
    );
  });
});
