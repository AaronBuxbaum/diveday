import { getDb } from "@/db/client";
import "@/test/harness";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { insertShop, insertStaff } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ticket = vi.fn(async (channel: string) => ({
  path: "/event/realtime",
  protocols: [],
  subscribe: channel,
}));
const liveChannel = vi.hoisted(() => vi.fn());
vi.mock("@/lib/platform/live-channel", () => ({ liveChannel }));

const ctx = fileScopedShopContext();
const { auth } = await import("@/db/accounts/auth");

import { GET } from "./route";

const ask = (tripId: string) =>
  GET(new Request(`http://localhost/api/trips/${tripId}/manifest-live`), {
    params: Promise.resolve({ id: tripId }),
  });

const signInAs = (personId: string, roles: DiveDaySession["user"]["roles"] = ["owner"]) =>
  vi.mocked(auth).mockResolvedValue({
    user: {
      personId,
      shopId: ctx.shop.id,
      shopSlug: "blue-mantis",
      name: "Dana Reyes",
      email: "staff@demo.invalid",
      roles,
    },
  });

async function seeded() {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("expected a seeded departure");
  return { db, shop, trip, ownerId: await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL) };
}

beforeEach(() => {
  vi.mocked(auth).mockReset();
  vi.mocked(getDb).mockReset();
  ticket.mockClear();
  liveChannel.mockReset().mockReturnValue({ ticket, send: vi.fn() });
});

describe("GET /api/trips/[id]/manifest-live", () => {
  it("hands staff a pass for their own shop's departure, and never from a cache", async () => {
    const { shop, trip, ownerId } = await seeded();
    signInAs(ownerId);
    const answer = await ask(trip.id);
    expect(answer.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await answer.json()).toMatchObject({ subscribe: `/manifest/${shop.id}/${trip.id}` });
  });

  it("gives another shop's staff a channel of their own shop, never this one's", async () => {
    const { db, shop, trip } = await seeded();
    const other = await insertShop(db);
    const theirs = (await insertStaff(db, other.id, ["owner"])).id;
    vi.mocked(auth).mockResolvedValue({
      user: {
        personId: theirs,
        shopId: other.id,
        shopSlug: other.slug,
        name: "Other Owner",
        email: "other@demo.invalid",
        roles: ["owner"],
      },
    });
    const { subscribe } = await (await ask(trip.id)).json();
    expect(subscribe).toBe(`/manifest/${other.id}/${trip.id}`);
    expect(subscribe).not.toContain(shop.id);
  });

  it("answers empty where no live service is set up", async () => {
    const { trip, ownerId } = await seeded();
    signInAs(ownerId);
    liveChannel.mockReturnValue(null);
    expect((await ask(trip.id)).status).toBe(204);
  });

  it("refuses a signed-out caller, a diver and an id that is not a uuid, signing nothing", async () => {
    const { trip, ownerId } = await seeded();
    vi.mocked(auth).mockResolvedValue(null);
    expect((await ask(trip.id)).status).toBe(401);
    signInAs(ownerId, ["diver"]);
    expect((await ask(trip.id)).status).toBe(401);
    signInAs(ownerId);
    expect((await ask("*")).status).toBe(404);
    expect(ticket).not.toHaveBeenCalled();
  });
});
