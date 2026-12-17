// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { and, asc, eq, gt } from "drizzle-orm";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shops, trips } from "@/db/schema";
import { diverTranslator } from "@/i18n/messages";
import { publicCoursesPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { drawn, type Element, elementsOf, everyElement } from "@/test/server-tree";
import { MonthSightingsSection } from "./_components/MonthSightingsShelf";
import { ScheduleReviewsSection } from "./_components/ScheduleReviewsSection";
import { ScheduleShelves } from "./_components/ScheduleShelves";
import { ShopPick } from "./_components/ShopPick";
import { ShopWelcome } from "./_components/ShopWelcome";
import { WeekLedger } from "./_components/WeekLedger";

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: vi.fn(),
  connection: vi.fn(async () => undefined),
}));
vi.mock("next/cache", async (original) => ({
  ...(await original<typeof import("next/cache")>()),
  cacheLife: vi.fn(),
}));
vi.mock("@/features/platform/render-connection", () => ({
  connectionForRoute: vi.fn(async () => undefined),
}));
vi.mock("@/db/client", async (original) => ({
  ...(await original<typeof import("@/db/client")>()),
  getDb: vi.fn(),
}));
vi.mock("next/headers", () => nextHeadersStub());
vi.mock("@/features/sites/trip-sightings", async (original) => {
  const real = await original<typeof import("@/features/sites/trip-sightings")>();
  return { ...real, siteSightings: vi.fn(real.siteSightings) };
});
vi.mock("./_components/schedule-reads", async (original) => {
  const real = await original<typeof import("./_components/schedule-reads")>();
  return { ...real, readSchedulePage: vi.fn(real.readSchedulePage) };
});
vi.mock("./_components/ShopfrontCounts", async (original) => {
  const real = await original<typeof import("./_components/ShopfrontCounts")>();
  return { ...real, ShopfrontCounts: vi.fn(real.ShopfrontCounts) };
});
vi.mock("./_components/OurYear", async (original) => {
  const real = await original<typeof import("./_components/OurYear")>();
  return { ...real, OurYearSection: vi.fn(real.OurYearSection) };
});
vi.mock("./_components/SafetyRecord", async (original) => {
  const real = await original<typeof import("./_components/SafetyRecord")>();
  return { ...real, SafetyRecordSection: vi.fn(real.SafetyRecordSection) };
});

const ctx = fileScopedShopContext();
const { getDb } = await import("@/db/client");
const scheduleReads = await import("./_components/schedule-reads");
const { ShopfrontCounts } = await import("./_components/ShopfrontCounts");
const { OurYearSection } = await import("./_components/OurYear");
const { SafetyRecordSection } = await import("./_components/SafetyRecord");
const { siteSightings } = await import("@/features/sites/trip-sightings");
const { readTripPage } = await import("./trips/[id]/_lib/page-reads");
const { default: SchedulePage } = await import("./page");
const { default: EmbeddedSchedulePage } = await import("./embed/calendar/page");
const t = diverTranslator("en-US");

afterEach(() => {
  cleanup();
  vi.mocked(ShopfrontCounts).mockClear();
  vi.mocked(OurYearSection).mockClear();
  vi.mocked(SafetyRecordSection).mockClear();
});

async function switchOn(values: Partial<typeof shops.$inferInsert>) {
  await ctx.db.update(shops).set(values).where(eq(shops.id, ctx.shop.id));
}

async function schedule(): Promise<Element[]> {
  vi.mocked(getDb).mockResolvedValue(ctx.db);
  const page = await SchedulePage({
    params: Promise.resolve({ shopSlug: ctx.shop.slug }),
    searchParams: Promise.resolve({}),
  });
  return everyElement(page);
}

function positionOf(elements: Element[], type: unknown, which = 0): number {
  return elements.map((element) => element.type).indexOf(type, which);
}

function welcome(elements: Element[]) {
  const [band] = elements.filter((element) => element.type === ShopWelcome);
  if (!band) throw new Error("no welcome band");
  return band.props;
}

describe("the public schedule's Our year panel", () => {
  it("is gated on the shop's switch and kept out of the embed", async () => {
    await switchOn({ publicYearEnabled: true, safetyRecordEnabled: true, embedsEnabled: true });
    const elements = await schedule();
    const [counts] = elements.filter((element) => element.type === ShopfrontCounts);
    expect(counts?.props.shop).toMatchObject({
      id: ctx.shop.id,
      publicYearEnabled: true,
      safetyRecordEnabled: true,
    });
    expect(positionOf(elements, ShopfrontCounts)).toBeGreaterThan(
      positionOf(elements, ScheduleReviewsSection),
    );
    const sections = (ShopfrontCounts as (props: object) => ReactNode)(counts?.props ?? {});
    expect(elementsOf(sections, OurYearSection).map((section) => section.props.shop)).toEqual([
      counts?.props.shop,
    ]);

    vi.mocked(getDb).mockRejectedValue(new Error("an Our year switched off reads nothing"));
    const off = { ...ctx.shop, publicYearEnabled: false };
    expect(await OurYearSection({ shop: off, locale: "en-US", t })).toBeNull();

    vi.mocked(getDb).mockResolvedValue(ctx.db);
    for (const section of [ShopfrontCounts, OurYearSection, SafetyRecordSection]) {
      vi.mocked(section).mockClear();
    }
    render(
      (await drawn(
        EmbeddedSchedulePage({
          params: Promise.resolve({ shopSlug: ctx.shop.slug }),
          searchParams: Promise.resolve({}),
        }),
      )) as ReactNode,
    );
    expect(ShopfrontCounts).not.toHaveBeenCalled();
    expect(OurYearSection).not.toHaveBeenCalled();
    expect(SafetyRecordSection).not.toHaveBeenCalled();
    expect(document.querySelector("#schedule")).not.toBeNull();
  });
});

describe("the public pages with sightings switched off", () => {
  it("draws no month shelf on the schedule", async () => {
    const elements = await schedule();
    const shelves = elements.filter(
      (element) => element.type === ScheduleShelves && element.props.only !== "courses",
    );
    expect(shelves).toHaveLength(1);
    const drawnShelves = (ScheduleShelves as (props: object) => ReactNode)(shelves[0]?.props ?? {});
    const [month] = elementsOf(drawnShelves, MonthSightingsSection);
    expect(month?.props.shop).toBe(shelves[0]?.props.shop);

    const on = { id: ctx.shop.id, sightingsEnabled: true };
    const props = { tz: ctx.shop.timezone, locale: "en-US", t };
    expect(MonthSightingsSection({ shop: on, ...props })).not.toBeNull();
    expect(
      MonthSightingsSection({ shop: { ...on, sightingsEnabled: false }, ...props }),
    ).toBeNull();
  });

  it("reads no site sightings for a trip page", async () => {
    vi.mocked(getDb).mockResolvedValue(ctx.db);
    const [trip] = await ctx.db
      .select({ id: trips.id })
      .from(trips)
      .where(and(eq(trips.shopId, ctx.shop.id), gt(trips.startsAt, nowDate())))
      .orderBy(asc(trips.startsAt))
      .limit(1);
    if (!trip) throw new Error("the seed has no upcoming departure");
    const tripPage = (sightingsEnabled: boolean) =>
      readTripPage(
        ctx.db,
        { ...ctx.shop, sightingsEnabled },
        {
          tripId: trip.id,
          isEmbed: false,
          bookingToken: undefined,
          interestId: undefined,
          handoffToken: null,
          payDue: false,
          session: Promise.resolve(null) as never,
          now: nowDate(),
        },
      );
    vi.mocked(siteSightings).mockClear();
    await tripPage(true);
    expect(siteSightings).toHaveBeenCalledWith(ctx.db, ctx.shop.id, expect.any(Array));
    vi.mocked(siteSightings).mockClear();
    await tripPage(false);
    expect(siteSightings).not.toHaveBeenCalled();
  });
});

describe("the public schedule's welcome band", () => {
  it("puts the shop's pick between the welcome and the timetable", async () => {
    const elements = await schedule();
    expect(positionOf(elements, ShopWelcome)).toBeGreaterThan(-1);
    expect(positionOf(elements, ShopPick)).toBeGreaterThan(positionOf(elements, ShopWelcome));
    expect(positionOf(elements, ShopPick)).toBeLessThan(positionOf(elements, WeekLedger));
  });

  it("stands above the timetable, and the full story stays below it", async () => {
    const elements = await schedule();
    expect(positionOf(elements, ShopWelcome)).toBeGreaterThan(-1);
    expect(positionOf(elements, ShopWelcome)).toBeLessThan(positionOf(elements, WeekLedger));
    const story = elements.findIndex(
      (element) => element.type === ScheduleShelves && element.props.only !== "courses",
    );
    expect(story).toBeGreaterThan(positionOf(elements, WeekLedger));
  });

  it("jumps to the board only when there is one and to courses only when the shop teaches", async () => {
    const full = welcome(await schedule());
    expect(full.seeScheduleHref).toBe("#schedule");
    expect(full.newToDivingHref).toBe(publicCoursesPath(ctx.shop.slug));

    const read = vi.mocked(scheduleReads.readSchedulePage);
    read.mockImplementationOnce(async (...args) => {
      const real = await vi
        .importActual<typeof import("./_components/schedule-reads")>("./_components/schedule-reads")
        .then((module) => module.readSchedulePage(...args));
      return {
        ...real,
        upcoming: [],
        range: { ...real.range, first: null },
        activeCourses: [],
      };
    });
    const empty = welcome(await schedule());
    expect(empty.seeScheduleHref).toBeNull();
    expect(empty.newToDivingHref).toBeNull();
  });
});
