import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { trips } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
  staffSession,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/features/accounts/session", () => ({
  requireShopSurface: vi.fn(),
  requireStaffSession: vi.fn(),
}));

const { getDb } = await import("@/db/client");
const { requireStaffSession } = await import("@/features/accounts/session");
const trainingMarkActions = await import("./training-mark-actions");

const SEEDED_INSTRUCTOR_EMAIL = "marcus@demo.invalid";

async function charterId(): Promise<string> {
  const [trip] = await ctx.db
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.shopId, ctx.shop.id), isNull(trips.courseId)))
    .orderBy(trips.startsAt, trips.id)
    .limit(1);
  if (!trip) throw new Error("the seed has no charter");
  return trip.id;
}

async function landingFor(email: string, run: (tripId: string) => Promise<unknown>) {
  const { db, shop } = ctx;
  vi.mocked(getDb).mockResolvedValue(db);
  const personId = await seededStaffPersonId(db, shop.id, email);
  vi.mocked(requireStaffSession).mockResolvedValue(
    staffSession({ shopId: shop.id, shopSlug: shop.slug, personId }),
  );
  const tripId = await charterId();
  return { tripId, to: await redirectedTo(() => run(tripId)) };
}

const ACTIONS = {
  clearTrainingDiveAction: trainingMarkActions.clearTrainingDiveAction,
  markTrainingDiveAction: trainingMarkActions.markTrainingDiveAction,
};

describe("who may mark or clear a training dive", () => {
  it("files every export under the trip-configuration gate", async () => {
    expect(Object.keys(trainingMarkActions).sort()).toEqual(Object.keys(ACTIONS));
    const refused = `?notice=not-authorized`;
    for (const [name, action] of Object.entries(ACTIONS)) {
      const run = (tripId: string) => action(tripId, new FormData());
      const captain = await landingFor(SEEDED_CAPTAIN_EMAIL, run);
      expect([name, captain.to]).toEqual([
        name,
        `/shop/${ctx.shop.slug}/trips/${captain.tripId}${refused}`,
      ]);
      for (const email of [SEEDED_OWNER_EMAIL, SEEDED_INSTRUCTOR_EMAIL]) {
        const allowed = await landingFor(email, run);
        expect([name, email, allowed.to.startsWith(`/shop/${ctx.shop.slug}/trips/`)]).toEqual([
          name,
          email,
          true,
        ]);
        expect([name, email, allowed.to.endsWith(refused)]).toEqual([name, email, false]);
      }
    }
  });
});
