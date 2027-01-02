import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import "@/test/harness";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DiveDaySession } from "@/db/accounts/auth";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { personRoles } from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { insertShop, insertStaff } from "@/test/rows";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

const ctx = fileScopedShopContext();
const { auth } = await import("@/db/accounts/auth");

import { GET } from "./route";

const UNKNOWN_TRIP = "11111111-1111-1111-1111-111111111111";

const ask = (tripId: string) =>
  GET(new Request(`http://localhost/api/trips/${tripId}/manifest-revision`), {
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
});

describe("GET /api/trips/[id]/manifest-revision", () => {
  it("answers a higher number after the departure changes, and never from a cache", async () => {
    const { db, shop, trip, ownerId } = await seeded();
    signInAs(ownerId);
    const first = await ask(trip.id);
    expect(first.headers.get("Cache-Control")).toBe("private, no-store");
    const { revision } = await first.json();
    await publishManifestEvent(db, shop.id, trip.id);
    expect(await (await ask(trip.id)).json()).toEqual({ revision: revision + 1 });
  });

  it("answers another shop's departure as it answers one that does not exist", async () => {
    const { db, shop, trip } = await seeded();
    await publishManifestEvent(db, shop.id, trip.id);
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
    const [real, unknown] = [await ask(trip.id), await ask(UNKNOWN_TRIP)];
    expect([real.status, unknown.status]).toEqual([200, 200]);
    expect(await real.json()).toEqual({ revision: 0 });
    expect(await unknown.json()).toEqual({ revision: 0 });
  });

  it("answers 404 for an id that is not a uuid", async () => {
    const { ownerId } = await seeded();
    signInAs(ownerId);
    expect((await ask("not-a-trip")).status).toBe(404);
  });

  it("refuses a signed-out caller and a diver without touching the database", async () => {
    const { trip, ownerId } = await seeded();
    vi.mocked(auth).mockResolvedValue(null);
    expect((await ask(trip.id)).status).toBe(401);
    signInAs(ownerId, ["diver"]);
    expect((await ask(trip.id)).status).toBe(401);
    expect(getDb).not.toHaveBeenCalled();
  });

  it("refuses the next ask once the role is gone, though the session still claims it", async () => {
    const { db, shop, trip } = await seeded();
    const captain = (await insertStaff(db, shop.id, ["captain"])).id;
    signInAs(captain, ["captain"]);
    expect((await ask(trip.id)).status).toBe(200);
    await db.delete(personRoles).where(eq(personRoles.personId, captain));
    expect((await ask(trip.id)).status).toBe(401);
  });

  it("refuses a disabled account, a deleted person and another shop's staff", async () => {
    const { db, shop, trip } = await seeded();
    const other = await insertShop(db);
    const people = [
      await insertStaff(db, shop.id, ["owner"], { account: { status: "disabled" } }),
      await insertStaff(db, shop.id, ["owner"], { deletedAt: new Date("2026-06-01T00:00:00Z") }),
      await insertStaff(db, other.id, ["owner"]),
    ];
    for (const { id } of people) {
      signInAs(id);
      expect((await ask(trip.id)).status).toBe(401);
    }
  });
});
