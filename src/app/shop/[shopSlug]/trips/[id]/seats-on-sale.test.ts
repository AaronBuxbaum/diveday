import { and, asc, eq, gt } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { trips } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import { staffTranslator } from "@/i18n/staff-messages";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { TripRosterContent, type TripRosterContentContext } from "./_components/TripRosterContent";
import { ManageTripPageBody } from "./page-body";

const ctx = fileScopedShopContext();

vi.mock("next/headers", () => nextHeadersStub());
vi.mock("next/server", () => ({ after: vi.fn() }));

type Props = Record<string, unknown> & { children?: unknown };
type Element = ReactElement<Props>;

function everyElement(node: unknown, found: Element[] = []): Element[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyElement(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as Element;
    found.push(element);
    for (const value of Object.values(element.props ?? {})) everyElement(value, found);
  }
  return found;
}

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
  const rosters = everyElement(page).filter((element) => element.type === TripRosterContent);
  expect(rosters).toHaveLength(1);
  const context = rosters[0]?.props.context as TripRosterContentContext | undefined;
  if (!context) throw new Error("the trip page drew no roster");
  return context;
}

function onHull(context: TripRosterContentContext, booked: number): TripRosterContentContext {
  return {
    ...context,
    soldElsewhere: false,
    actions: {
      ...context.actions,
      carryWaitlistAction: context.actions.carryWaitlistAction ?? (() => undefined),
      moveSeat: {
        action: () => undefined,
        departed: false,
        started: false,
        targets: [
          {
            id: "another-departure",
            label: "Another departure",
            seatsLeft: 6,
            startsAt: "2027-01-09T13:00:00.000Z",
            localDay: "2027-01-09",
            dayLabel: "Sat, Jan 9",
            timeLabel: "8:00 AM",
          },
        ],
      },
    },
    guests: {
      ...context.guests,
      demand: null,
      trip: { ...context.guests.trip, capacity: 14, sellableCapacity: 12, booked },
    },
  } as TripRosterContentContext;
}

function drawn(context: TripRosterContentContext) {
  const roster = TripRosterContent({ context });
  const [card] = named(roster, "FillingCard");
  if (!card) throw new Error("no fill card while filling");
  const fill = (card.type as (props: Props) => unknown)(card.props);
  const [seats] = named(fill, "FillSeatsCard");
  const [section] = named(roster, "RosterSection");
  return {
    heading: seats?.props.heading,
    carry: named(fill, "CarryWaitlistForm").length,
    rosterTrip: section?.props.trip as { capacity: number; booked: number } | undefined,
  };
}

describe("staff seats-left on a departure", () => {
  for (const file of ["page.tsx", "_components/TripRosterContent.tsx"]) {
    it(`${file} never counts open seats against the stated capacity`, async () => {
      const context = await rosterContext(await tripDaysAway());
      expect(context.phase).toBe("filling");
      const t = staffTranslator(context.locale);
      const twoLeft = drawn(onHull(context, 10));
      expect(twoLeft.heading).toBe(t("trips.clock.filling.fillLast", { count: 2 }));
      expect(twoLeft.rosterTrip).toMatchObject({ capacity: 12, booked: 10 });
      expect(twoLeft.carry).toBe(0);
      const certificateFull = drawn(onHull(context, 12));
      expect(certificateFull.heading).not.toBe(t("trips.clock.filling.fillLast", { count: 2 }));
      expect(String(certificateFull.heading)).toBe(
        t("trips.whoWantsIn.heading", {
          count: Number(String(certificateFull.heading).match(/\d+/)?.[0] ?? 0),
        }),
      );
      expect(certificateFull.rosterTrip).toMatchObject({ capacity: 12, booked: 12 });
      expect(certificateFull.carry).toBe(1);
    });
  }
});
