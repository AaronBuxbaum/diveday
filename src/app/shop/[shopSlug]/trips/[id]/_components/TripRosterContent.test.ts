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
import { RosterSection } from "./RosterSection";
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
      guests: { ...context.guests, demand: { unmetSeats: 3 } },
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

describe("the acts the ledger is handed", () => {
  const act = () => undefined;
  const ledger = (context: TripRosterContentContext) =>
    onlyDrawn(TripRosterContent({ context }), RosterSection).props;

  it("offers a course act, a pickup or a lunch note only where the departure has one", async () => {
    const context = await rosterContext(await tripDaysAway());
    const offered = (over: {
      guests?: Partial<TripRosterContentContext["guests"]>;
      offersHotelPickup?: boolean;
    }) =>
      ledger({
        ...context,
        offersHotelPickup: over.offersHotelPickup ?? false,
        actions: {
          ...context.actions,
          certifyDiverAction: act,
          setCourseMaterialsDoneAction: act,
          setCourseStepDoneAction: act,
          updateBookingPickupAction: act,
          updateBookingDietaryNoteAction: act,
        },
        guests: { ...context.guests, ...over.guests },
      }).actions;
    const { trip } = context.guests;
    const none = offered({
      guests: {
        certifies: false,
        courseHasMaterials: false,
        courseSteps: [],
        trip: { ...trip, lunchAboard: false },
      },
    });
    const every = offered({
      offersHotelPickup: true,
      guests: {
        certifies: true,
        courseHasMaterials: true,
        courseSteps: ["Pool one"],
        trip: { ...trip, lunchAboard: true },
      },
    });
    for (const name of [
      "certifyDiverAction",
      "setCourseMaterialsDoneAction",
      "setCourseStepDoneAction",
      "updatePickupAction",
      "updateDietaryNoteAction",
    ] as const) {
      expect(none[name], name).toBeUndefined();
      expect(every[name], name).toBe(act);
    }
  });

  it("takes the checks and training marks off a finished departure's record", async () => {
    const context = await rosterContext(await tripDaysAway());
    const actions = {
      ...context.actions,
      markTrainingDiveAction: act,
      clearTrainingDiveAction: act,
    };
    const record = {
      dock: new Map(),
      afterDive: new Set<string>(),
      rollCallTaken: true,
      unaccounted: new Set<string>(),
      countedAboardBlocked: new Map(),
    };
    expect(ledger({ ...context, record: undefined, actions }).actions).toMatchObject({
      markTrainingDiveAction: act,
      clearTrainingDiveAction: act,
    });
    const finished = ledger({ ...context, record, actions }).actions;
    expect(finished.markTrainingDiveAction).toBeUndefined();
    expect(finished.clearTrainingDiveAction).toBeUndefined();
    expect(finished.agencyCheckAction).toBeUndefined();
    expect(finished.agencyListedAction).toBeUndefined();
  });

  it("hands over the seats and their facts, and drops the add door while the form is open", async () => {
    const context = await rosterContext(await tripDaysAway());
    const open = { ...context, acceptsDivers: true, addGuestHref: "/add" };
    const shown = ledger({ ...open, keepOpenBookingId: "b1", addBand: { open: false } });
    expect(shown.rows).toMatchObject({
      roster: context.guests.roster,
      readinessByBooking: context.guests.byBooking.readiness,
      waiverByBooking: context.guests.byBooking.waiver,
      rentalFitByBooking: context.guests.byBooking.rentalFit,
      nitroxByBooking: context.guests.byBooking.nitrox,
      paymentMarksByBooking: context.guests.paymentMarksByBooking,
      keepOpenBookingId: "b1",
    });
    expect(shown.slots.addGuestHref).toBe("/add");
    expect(ledger({ ...open, addBand: { open: true } }).slots.addGuestHref).toBeNull();
    expect(ledger({ ...open, acceptsDivers: false }).slots.addGuestHref).toBeNull();
  });
});
