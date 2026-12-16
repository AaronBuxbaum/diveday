import { and, asc, eq, gt } from "drizzle-orm";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { trips, tripsWithDeleted } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { shopClock } from "@/features/day/shop-clock";
import { nowDate } from "@/lib/time/clock";
import { CLOCK_PHASES } from "@/lib/trips/trip-clock";
import { fileScopedShopContext } from "@/test/db";
import { findElements } from "@/test/jsx-inspect";
import { nextHeadersStub } from "@/test/next-headers";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId, staffSession } from "@/test/staff-session";
import { CheckInPhase } from "./_components/phases/CheckInPhase";
import { EditTrip } from "./_components/phases/EditTrip";
import { FillingPhase } from "./_components/phases/FillingPhase";
import { PhaseHeading } from "./_components/phases/PhaseHeading";
import { ReadyPhase } from "./_components/phases/ReadyPhase";
import { WaterPhase } from "./_components/phases/WaterPhase";
import { WrappedPhase } from "./_components/phases/WrappedPhase";
import { TripHeader } from "./_components/TripHeader";
import { TripPhaseStrip } from "./_components/TripPhaseStrip";
import { ManageTripPageBody } from "./page-body";

const ctx = fileScopedShopContext();

vi.mock("next/headers", () => nextHeadersStub());
vi.mock("next/server", () => ({ after: vi.fn() }));

type Props = Record<string, unknown> & { children?: unknown };

const PANELS = {
  filling: FillingPhase,
  ready: ReadyPhase,
  checkin: CheckInPhase,
  water: WaterPhase,
  wrapped: WrappedPhase,
  edit: EditTrip,
} as const;

const VIEWS: ReadonlyArray<[keyof typeof PANELS, Record<string, string>]> = [
  ...CLOCK_PHASES.map((phase): [keyof typeof PANELS, Record<string, string>] => [phase, { phase }]),
  ["edit", { view: "edit" }],
];

async function tripPage(tripId: string, searchParams: Record<string, string> = {}) {
  const { db } = ctx;
  const shop = await getShopById(db, ctx.shop.id);
  if (!shop) throw new Error("demo shop missing");
  const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  return ManageTripPageBody({
    surface: {
      db,
      shop,
      clock: shopClock(shop),
      session: staffSession({ shopId: shop.id, shopSlug: shop.slug, personId: owner }),
    },
    params: { shopSlug: shop.slug, id: tripId },
    searchParams,
  });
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

async function cancel(tripId: string) {
  await ctx.db
    .update(tripsWithDeleted)
    .set({ status: "cancelled", cancelledAt: nowDate() })
    .where(eq(tripsWithDeleted.id, tripId));
}

function stack(tree: unknown): ReactElement<Props>[] {
  const [page] = findElements<Props>(tree, "div");
  expect(page).toBeDefined();
  const children = page?.props.children;
  return (Array.isArray(children) ? children : [children]).filter(
    (child): child is ReactElement<Props> =>
      child !== null && typeof child === "object" && "type" in child,
  );
}

function everyElement(node: unknown, found: ReactElement<Props>[] = []): ReactElement<Props>[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) everyElement(child, found);
    return found;
  }
  if ("type" in node && "props" in node) {
    const element = node as ReactElement<Props>;
    found.push(element);
    for (const value of Object.values(element.props ?? {})) everyElement(value, found);
  }
  return found;
}

function only<P>(tree: unknown, component: unknown): ReactElement<P> {
  const found = everyElement(tree).filter((element) => element.type === component);
  expect(found).toHaveLength(1);
  return found[0] as unknown as ReactElement<P>;
}

describe("the trip page as The Clock", () => {
  it("draws the phase strip right under the header, on every trip but Edit trip", async () => {
    const tripId = await tripDaysAway();
    const pages = async () => {
      const out: Array<[string, unknown]> = [];
      for (const [name, search] of VIEWS) out.push([name, await tripPage(tripId, search)]);
      return out;
    };
    const open = await pages();
    await cancel(tripId);
    const cancelled = await pages();
    for (const [name, tree] of [...open, ...cancelled]) {
      const [header, heading] = stack(tree);
      expect(header?.type, name).toBe(TripHeader);
      expect(heading?.type, name).toBe(PhaseHeading);
      const strip = heading?.props.strip as ReactElement<Props>;
      expect(strip.type, name).toBe(TripPhaseStrip);
      const drawn = PhaseHeading(heading?.props as Parameters<typeof PhaseHeading>[0]);
      if (name === "edit") {
        expect(heading?.props.showDetails, name).toBe(true);
        expect(drawn, name).toBeNull();
      } else {
        expect(heading?.props.showDetails, name).toBe(false);
        const first = (drawn as ReactElement<Props>).props.children as unknown[];
        expect(first[0], name).toBe(strip);
        expect(findElements(drawn, TripPhaseStrip), name).toHaveLength(1);
      }
    }
  });

  it("renders one panel per phase, each from its own file, and Edit trip", async () => {
    const tripId = await tripDaysAway();
    for (const [name, search] of VIEWS) {
      const tree = await tripPage(tripId, search);
      const drawn = Object.entries(PANELS)
        .filter(([, panel]) => everyElement(tree).some((element) => element.type === panel))
        .map(([panel]) => panel);
      expect(drawn, name).toEqual([name]);
      only(tree, PANELS[name]);
    }
  });

  it("keeps the Roll call door on a cancelled trip", async () => {
    const tripId = await tripDaysAway();
    const doors = async () => {
      const out: Record<string, unknown> = {};
      for (const [name, search] of VIEWS) {
        const header = only<Props>(await tripPage(tripId, search), TripHeader);
        const drawn = TripHeader(header.props as Parameters<typeof TripHeader>[0]);
        const quiet = everyElement(drawn).filter(
          (element) => element.props["data-roll-call-door"] !== undefined,
        );
        out[name] = { place: header.props.rollCall, quiet: quiet.map((link) => link.props.href) };
      }
      return out;
    };
    const open = (await doors()) as Record<string, { place: string }>;
    expect(open.filling?.place).toBe("more");
    expect(open.ready?.place).toBe("more");
    await cancel(tripId);
    const manifest = `/shop/${ctx.shop.slug}/trips/${tripId}/manifest`;
    const door = { place: "header", quiet: [manifest] };
    expect(await doors()).toEqual(Object.fromEntries(VIEWS.map(([name]) => [name, door])));
  });
});
