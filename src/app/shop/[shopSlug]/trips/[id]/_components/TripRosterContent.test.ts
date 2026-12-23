import { and, asc, eq, gt } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import "@/test/fake-next-server";
import { trips, tripsWithDeleted } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import { staffTranslator } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { onlyDrawn } from "@/test/element-of";
import { type Element, everyElement } from "@/test/server-tree";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { ManageTripPageBody } from "../page-body";
import { TripRosterContent, type TripRosterContentContext } from "./TripRosterContent";
import "@/test/harness";

const ctx = fileScopedShopContext();

function named(node: unknown, name: string): Element[] {
  return everyElement(node).filter(
    (element) => typeof element.type === "function" && element.type.name === name,
  );
}

async function tripDaysAway() {
  const [trip] = await ctx.db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, ctx.shop.id),
        eq(trips.status, "scheduled"),
        gt(trips.startsAt, new Date(nowDate().getTime() + 3 * 24 * 60 * 60 * 1000)),
      ),
    )
    .orderBy(asc(trips.startsAt), asc(trips.id))
    .limit(1);
  if (!trip) throw new Error("the seed has no trip three days out");
  return trip.id;
}

async function rosterContext(tripId: string): Promise<TripRosterContentContext> {
  const { db } = ctx;
  const shop = await getShopById(db, ctx.shop.id);
  if (!shop) throw new Error("demo shop missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const page = await ManageTripPageBody({
    surface: {
      db,
      shop,
      clock: shopClock(shop),
      session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
    },
    params: { shopSlug: shop.slug, id: tripId },
    searchParams: { phase: "filling" },
  });
  return onlyDrawn(page, TripRosterContent).props.context;
}

function fillCards(context: TripRosterContentContext): Element[] {
  return named(TripRosterContent({ context }), "FillingCard");
}

describe("the roster's unmet-demand panel", () => {
  it("balances its heading", async () => {
    const context = await rosterContext(await tripDaysAway());
    const t = staffTranslator(context.locale);
    const demanded: TripRosterContentContext = {
      ...context,
      soldElsewhere: false,
      guests: { ...context.guests, demand: { unmetSeats: 3, waitlistThreshold: 3 } },
    };
    const headings = everyElement(TripRosterContent({ context: demanded })).filter(
      (element) =>
        element.type === "h2" && element.props.children === t("trips.guests.demandHeading"),
    );
    expect(headings).toHaveLength(1);
    expect(String(headings[0]?.props.className).split(/\s+/)).toContain("text-balance");
  });
});

describe("the Fill the last N card", () => {
  it("is drawn only while filling, and left out on a cancelled departure", async () => {
    const tripId = await tripDaysAway();
    const open = await rosterContext(tripId);
    expect(open.guests.cancelled).toBe(false);
    expect(open.phase).toBe("filling");
    for (const phase of ["filling", "ready", "checkin", "listed"] as const) {
      expect(fillCards({ ...open, phase }), phase).toHaveLength(phase === "filling" ? 1 : 0);
    }
    await ctx.db
      .update(tripsWithDeleted)
      .set({ status: "cancelled", cancelledAt: nowDate() })
      .where(eq(tripsWithDeleted.id, tripId));
    const cancelled = await rosterContext(tripId);
    expect(cancelled.guests.cancelled).toBe(true);
    expect(fillCards(cancelled)).toEqual([]);
    expect(fillCards({ ...cancelled, phase: "filling" })).toEqual([]);
  });
});
