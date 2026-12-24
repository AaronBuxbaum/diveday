// @vitest-environment node
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { courses, diveSites, tripsWithDeleted } from "@/db/schema/index";
import { createTrip, setTripStatus } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { callable } from "@/test/callable";
import { fileScopedShopContext } from "@/test/db";
import { instance, record } from "@/test/narrow";
import { insertShop } from "@/test/rows";
import { publicRouteLookup } from "./public-route-existence";
import type { PublicRouteQuery } from "./public-route-shape";

const ctx = fileScopedShopContext();
const HOUR_MS = 60 * 60 * 1000;

async function routeExists(db: AppDb, shape: PublicRouteQuery): Promise<boolean> {
  return (await publicRouteLookup(db, shape)).exists;
}

/**
 * Counts `db.select()` calls, the round trips a shape costs; for `region`, `listedShopScope`'s
 * `exists(...)` subquery counts once more without leaving on its own.
 */
function countingDb(db: AppDb): { db: AppDb; reads: () => number } {
  let reads = 0;
  const counting = new Proxy(db, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (property !== "select" || typeof value !== "function") return value;
      return (...args: unknown[]) => {
        reads += 1;
        return callable(value).apply(target, args);
      };
    },
  });
  return { db: counting, reads: () => reads };
}

async function aCourseSlug(): Promise<string> {
  const [course] = await ctx.db
    .select({ slug: courses.slug })
    .from(courses)
    .where(eq(courses.shopId, ctx.shop.id))
    .orderBy(courses.title, courses.id)
    .limit(1);
  if (!course) throw new Error("seed: the demo shop has no courses");
  return course.slug;
}

async function aSiteSlug(): Promise<string> {
  const [site] = await ctx.db
    .select({ slug: diveSites.slug })
    .from(diveSites)
    .where(eq(diveSites.shopId, ctx.shop.id))
    .orderBy(diveSites.name, diveSites.id)
    .limit(1);
  if (!site) throw new Error("seed: the demo shop has no dive sites");
  return site.slug;
}

async function aDeparture(overrides: Partial<Parameters<typeof createTrip>[1]> = {}) {
  const startsAt = new Date(nowDate().getTime() + 3 * 24 * HOUR_MS);
  const trip = await createTrip(ctx.db, {
    shopId: ctx.shop.id,
    title: "Probe",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
    capacity: 4,
    ...overrides,
  });
  if (!trip) throw new Error("createTrip refused the probe departure");
  return trip.id;
}

async function anotherShop(): Promise<string> {
  const slug = `other-shop-${randomUUID().slice(0, 8)}`;
  await insertShop(ctx.db, { name: "Other Shop", slug, timezone: "America/New_York" });
  return slug;
}

describe("publicRouteLookup", () => {
  it("answers a malformed shape with the one read that frames it", async () => {
    // A segment no shop could have minted needs no query; the shop read is still made, once.
    const counting = countingDb(ctx.db);
    await expect(
      publicRouteLookup(counting.db, { kind: "malformed", shopSlug: ctx.shop.slug }),
    ).resolves.toEqual({ exists: false, shopExists: true, hidden: false });
    expect(counting.reads()).toBe(1);
  });

  /** The fact the proxy stamps on `REFUSED_SHOP_SLUG_HEADER`: a dead link under a live shop is owed that shop's 404. */
  it("says whether the shop is there, on the same read that refuses the route", async () => {
    const counting = countingDb(ctx.db);
    await expect(
      publicRouteLookup(counting.db, {
        kind: "course",
        shopSlug: ctx.shop.slug,
        courseSlug: "never-minted-course",
      }),
    ).resolves.toEqual({ exists: false, shopExists: true, hidden: false });
    expect(counting.reads()).toBe(2);

    // No shop, so nothing under it is looked up and nothing frames the 404.
    const missing = countingDb(ctx.db);
    await expect(
      publicRouteLookup(missing.db, {
        kind: "course",
        shopSlug: "no-such-shop",
        courseSlug: "never-minted-course",
      }),
    ).resolves.toEqual({ exists: false, shopExists: false, hidden: false });
    expect(missing.reads()).toBe(1);
  });

  it("finds a live shop and refuses a slug nobody holds", async () => {
    await expect(routeExists(ctx.db, { kind: "shop", shopSlug: ctx.shop.slug })).resolves.toBe(
      true,
    );
    await expect(routeExists(ctx.db, { kind: "shop", shopSlug: "no-such-shop" })).resolves.toBe(
      false,
    );
  });

  /** This module reports `isActive` rather than applying it; `src/proxy.ts` refuses a reader with no signed preview. */
  it("finds a course a shop has hidden, and says it is hidden", async () => {
    const courseSlug = await aCourseSlug();
    const shape = { kind: "course", shopSlug: ctx.shop.slug, courseSlug } as const;
    await expect(publicRouteLookup(ctx.db, shape)).resolves.toEqual({
      exists: true,
      shopExists: true,
      hidden: false,
    });
    await expect(
      publicRouteLookup(ctx.db, {
        kind: "course",
        shopSlug: ctx.shop.slug,
        courseSlug: "never-minted-course",
      }),
    ).resolves.toEqual({ exists: false, shopExists: true, hidden: false });

    // Hidden is still `exists`: the page serves it to this shop's live staff.
    await ctx.db
      .update(courses)
      .set({ isActive: false })
      .where(and(eq(courses.shopId, ctx.shop.id), eq(courses.slug, courseSlug)));
    await expect(publicRouteLookup(ctx.db, shape)).resolves.toEqual({
      exists: true,
      shopExists: true,
      hidden: true,
    });

    // A slug that names nothing is never "hidden".
    await expect(
      publicRouteLookup(ctx.db, {
        kind: "course",
        shopSlug: ctx.shop.slug,
        courseSlug: "never-minted-course",
      }),
    ).resolves.toEqual({ exists: false, shopExists: true, hidden: false });
  });

  it("finds a dive site, and refuses a slug the shop never minted", async () => {
    const siteSlug = await aSiteSlug();
    await expect(
      routeExists(ctx.db, { kind: "site", shopSlug: ctx.shop.slug, siteSlug }),
    ).resolves.toBe(true);
    await expect(
      routeExists(ctx.db, {
        kind: "site",
        shopSlug: ctx.shop.slug,
        siteSlug: "never-minted-reef",
      }),
    ).resolves.toBe(false);
  });

  it("finds a departure, and refuses an id no departure carries", async () => {
    const tripId = await aDeparture();
    await expect(
      routeExists(ctx.db, { kind: "trip", shopSlug: ctx.shop.slug, tripId }),
    ).resolves.toBe(true);
    await expect(
      routeExists(ctx.db, { kind: "trip", shopSlug: ctx.shop.slug, tripId: randomUUID() }),
    ).resolves.toBe(false);
  });

  it("refuses another shop's course, dive site and departure", async () => {
    const shopSlug = await anotherShop();
    const [courseSlug, siteSlug, tripId] = [
      await aCourseSlug(),
      await aSiteSlug(),
      await aDeparture(),
    ];
    await expect(routeExists(ctx.db, { kind: "course", shopSlug, courseSlug })).resolves.toBe(
      false,
    );
    await expect(routeExists(ctx.db, { kind: "site", shopSlug, siteSlug })).resolves.toBe(false);
    await expect(routeExists(ctx.db, { kind: "trip", shopSlug, tripId })).resolves.toBe(false);
  });

  /** Cancelled and unlisted departures are the page's to decline; the edge cannot see the reader. */
  it("never refuses a departure still on the board, whatever the page will make of it", async () => {
    const cancelled = await aDeparture();
    await setTripStatus(ctx.db, { shopId: ctx.shop.id, tripId: cancelled, status: "cancelled" });
    const unlisted = await aDeparture({ isPrivate: true });

    for (const tripId of [cancelled, unlisted]) {
      await expect(
        routeExists(ctx.db, { kind: "trip", shopSlug: ctx.shop.slug, tripId }),
      ).resolves.toBe(true);
    }
  });

  it("refuses a departure the shop took off the board", async () => {
    // `getTripWithBooked` 404s a deleted row, so refusing it here matches the page.
    const removed = await aDeparture();
    await ctx.db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, removed));
    await expect(
      routeExists(ctx.db, { kind: "trip", shopSlug: ctx.shop.slug, tripId: removed }),
    ).resolves.toBe(false);
  });
});

/**
 * A shop slug is not pattern-checked, so Postgres can refuse it as a text parameter; the proxy's
 * `catch` and `src/features/platform/db-failure.ts` rely on that raise.
 */
describe("a slug the driver cannot send", () => {
  it("raises, carrying a SQLSTATE on the cause and the parameter in the wrapper's message", async () => {
    const slug = `blue${String.fromCharCode(0)}mantis`;
    const raised = await routeExists(ctx.db, { kind: "shop", shopSlug: slug }).then(
      () => null,
      (error: unknown) => error,
    );
    expect(raised).toBeInstanceOf(Error);
    // Class 22, data exception: a server received the statement and refused it,
    // which is exactly what tells the classifier nothing is down.
    expect(record(instance(raised, Error).cause).code).toBe("22021");
    // drizzle leaves bound parameters out of its wrapper unless a client opts into `paramsInErrors`.
    expect(instance(raised, Error).message).toContain('"shops"."slug" = $1');
    expect(instance(raised, Error).message).not.toContain(slug);
  });
});
