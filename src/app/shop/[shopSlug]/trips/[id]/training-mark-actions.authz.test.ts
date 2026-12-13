import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { trips } from "@/db/schema";
import { staffDefs } from "@/db/seed/cast";
import { canConfigureTrips } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, seededStaffPersonId, staffSession } from "@/test/staff-session";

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

async function staffAndWhetherTheyMayConfigure() {
  const { loadActiveStaffRoles } = await import("@/db/accounts/authz");
  const staff = [];
  for (const { local } of staffDefs) {
    const email = `${local}@demo.invalid`;
    const personId = await seededStaffPersonId(ctx.db, ctx.shop.id, email);
    const roles = await loadActiveStaffRoles(ctx.db, ctx.shop.id, personId);
    staff.push({ email, roles, mayConfigure: roles !== null && canConfigureTrips(roles) });
  }
  return staff;
}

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
    const STAFF = await staffAndWhetherTheyMayConfigure();
    const refusedRoles = STAFF.filter((staffer) => !staffer.mayConfigure).flatMap(
      (staffer) => staffer.roles ?? [],
    );
    expect(refusedRoles).toEqual(expect.arrayContaining(["divemaster", "captain"]));
    expect(STAFF.filter((staffer) => staffer.mayConfigure).length).toBeGreaterThanOrEqual(2);
    const refused = `?notice=not-authorized`;
    for (const [name, action] of Object.entries(ACTIONS)) {
      const run = (tripId: string) => action(tripId, new FormData());
      const letIn: Array<[string, boolean]> = [];
      for (const { email } of STAFF) {
        const { tripId, to } = await landingFor(email, run);
        expect([name, email, to.startsWith(`/shop/${ctx.shop.slug}/trips/${tripId}`)]).toEqual([
          name,
          email,
          true,
        ]);
        letIn.push([email, !to.endsWith(refused)]);
      }
      expect([name, letIn]).toEqual([name, STAFF.map((s) => [s.email, s.mayConfigure])]);
    }
  });
});
