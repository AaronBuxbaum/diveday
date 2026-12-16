import { and, eq, ne, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { recordCrewRollCall } from "@/db/boarding/manifests";
import { bookings, tripAssignments, tripsWithDeleted } from "@/db/schema";
import { staffTranslator } from "@/i18n/staff-messages";
import { withholdHeldSeatParticulars } from "@/lib/bookings/held-seat";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { nextHeadersStub } from "@/test/next-headers";
import { redirectedTo } from "@/test/staff-session";
import { TripPacket } from "../_components/packet/TripPacket";
import { RollCallButton } from "../_components/RollCallButton";
import { BoatTabPaper } from "./_components/BoatTabPaper";
import { CancelledRollCallBanner } from "./_components/CancelledRollCallBanner";
import { CrewRollCall } from "./_components/CrewRollCall";
import { DeckCountPanel } from "./_components/DeckCount";
import { DeckRollCall } from "./_components/DeckRollCall";
import { DiverRollCall } from "./_components/DiverRollCall";
import { DockDesk } from "./_components/DockDesk";
import { ManifestPaper } from "./_components/ManifestPaper";
import {
  type Context,
  type Element,
  elementsOf,
  everyElement,
  expand,
  manifestPage,
  ownerSurface,
  type Props,
} from "./page.test-support";

const ctx = fileScopedShopContext();

vi.mock("next/headers", () => nextHeadersStub());
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NOT_FOUND");
  }),
}));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn(async () => ctx.db) };
});

async function crewedTripDaysAway(ctx: Context): Promise<string> {
  const rows = await ctx.db.execute<{ id: string }>(sql`
    select t.id from trips t
    where t.shop_id = ${ctx.shop.id}
      and t.status = 'scheduled'
      and t.deleted_at is null
      and t.starts_at > ${new Date(nowDate().getTime() + 3 * 24 * 60 * 60 * 1000)}
      and exists (select 1 from trip_assignments a where a.trip_id = t.id)
      and (select count(*) from bookings b where b.trip_id = t.id and b.status <> 'cancelled') >= 2
    order by t.starts_at, t.id
    limit 1`);
  const id = rows.rows[0]?.id;
  if (!id) throw new Error("the seed has no crewed trip with two guests three days out");
  return id;
}

async function cancelTrip(ctx: Context, tripId: string) {
  await ctx.db
    .update(tripsWithDeleted)
    .set({ status: "cancelled", cancelledAt: nowDate() })
    .where(eq(tripsWithDeleted.id, tripId));
}

async function holdSeat(ctx: Context, bookingId: string, bookedAs: string) {
  await ctx.db
    .update(bookings)
    .set({ identityUnconfirmedAt: nowDate(), identityBookedAs: bookedAs })
    .where(eq(bookings.id, bookingId));
}

const PAPER = new Set<unknown>([BoatTabPaper, ManifestPaper]);

type Seat = {
  bookingId: string;
  fullName: string;
  email: string | null;
  emergencyContactName: string | null;
  emergencyContactPhone: string | null;
  identityWithheld?: boolean;
};

async function packetPaper(tripId: string) {
  const surface = await ownerSurface(ctx);
  const sheets = await TripPacket({
    shop: surface.shop,
    session: surface.session,
    shopSlug: surface.shop.slug,
    tripId,
    locale: "en-US",
    t: staffTranslator("en-US"),
  });
  if (!sheets) throw new Error("the packet found no departure");
  return expand(sheets(null), PAPER);
}

function one(tree: unknown, type: unknown): Element {
  const found = elementsOf(tree, type);
  expect(found).toHaveLength(1);
  return found[0] as Element;
}

async function heldSeatOn(tripId: string) {
  const [seat] = await ctx.db
    .select({ bookingId: bookings.id })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), ne(bookings.status, "cancelled")))
    .orderBy(bookings.id)
    .limit(1);
  if (!seat) throw new Error("the trip has no guest");
  const bookedAs = "Walk Up Guest";
  await holdSeat(ctx, seat.bookingId, bookedAs);
  return { ...seat, bookedAs };
}

describe("the dock desk's seat list", () => {
  it("reads the withheld manifest, never the raw departure one", async () => {
    const tripId = await crewedTripDaysAway(ctx);
    const held = await heldSeatOn(tripId);
    const page = await manifestPage(ctx, tripId);
    const desks = elementsOf(expand(page, PAPER), DockDesk);
    expect(desks.map((desk) => desk.props.paper === true)).toEqual([true, false]);
    const packet = one(await packetPaper(tripId), DockDesk);
    expect(packet.props.paper).toBe(true);

    const view = one(page, DeckRollCall).props.view as {
      departureManifest: { divers: Seat[] };
    };
    const raw = view.departureManifest.divers.filter((seat) => seat.bookingId === held.bookingId);
    expect(raw).toHaveLength(1);
    const matched = raw[0] as Seat;
    expect(matched.identityWithheld).not.toBe(true);
    const particulars = [
      matched.email,
      matched.emergencyContactName,
      matched.emergencyContactPhone,
    ].filter((value): value is string => typeof value === "string" && value !== "");
    expect(particulars.length).toBeGreaterThan(0);

    for (const desk of [...desks, packet]) {
      const seats = desk.props.seats as Seat[];
      expect(seats.map((seat) => seat.bookingId).sort()).toEqual(
        view.departureManifest.divers.map((seat) => seat.bookingId).sort(),
      );
      const mine = seats.filter((seat) => seat.bookingId === held.bookingId);
      expect(mine).toHaveLength(1);
      expect(mine[0]).toMatchObject({
        fullName: held.bookedAs,
        identityWithheld: true,
        email: null,
        emergencyContactName: null,
        emergencyContactPhone: null,
      });
      const shown = JSON.stringify(mine[0]);
      for (const value of particulars) expect(shown).not.toContain(value);
      for (const seat of seats) {
        expect(withholdHeldSeatParticulars(seat as never)).toEqual(seat);
      }
    }
  });
});

describe("a stale checkpoint in the URL", () => {
  it("redirects to the manifest without it", async () => {
    const tripId = await crewedTripDaysAway(ctx);
    const manifest = `/shop/${ctx.shop.slug}/trips/${tripId}/manifest`;
    for (const stale of ["after_dive_9", "nonsense", ""]) {
      expect(await redirectedTo(() => manifestPage(ctx, tripId, { checkpoint: stale }))).toBe(
        manifest,
      );
    }
    const dock = await manifestPage(ctx, tripId, { checkpoint: "departure" });
    expect(elementsOf(dock, DeckRollCall)).toHaveLength(1);
  });
});

function recordsOn(deck: Element) {
  const drawn = DeckRollCall(deck.props as Parameters<typeof DeckRollCall>[0]) as Element;
  const people = drawn.props.people as Array<{ role: string; record: unknown }>;
  const t = staffTranslator("en-US");
  const notCounted = t("manifest.deck.notCounted");
  return people.map((person) => ({
    role: person.role,
    buttons: elementsOf(person.record, RollCallButton).length,
    notCounted: everyElement(person.record).some(
      (element) => element.props.children === notCounted,
    ),
  }));
}

async function rollCallFaces(tripId: string) {
  const page = await manifestPage(ctx, tripId);
  const screen = expand(page, PAPER);
  const deck = one(page, DeckRollCall);
  const view = deck.props.view as { cancelled: unknown; rollCall: Record<string, Props> };
  const packet = await packetPaper(tripId);
  const lists = [screen, packet].flatMap((tree) => [
    ...elementsOf(tree, DiverRollCall).map((list) => (list.props.context as Props).rollCallClosed),
    ...elementsOf(tree, CrewRollCall).map((list) => list.props.rollCallClosed),
  ]);
  return {
    viewCancelled: view.cancelled,
    viewLists: [view.rollCall.divers?.rollCallClosed, view.rollCall.crew?.rollCallClosed],
    banners: [screen, packet].flatMap((tree) =>
      elementsOf(tree, CancelledRollCallBanner).map((banner) => banner.props.state),
    ),
    lists,
    countPanels: elementsOf(page, DeckCountPanel).length,
    records: recordsOn(deck),
  };
}

describe("a cancelled departure's roll call", () => {
  it("reads the writers' gate and closes both lists and the banner on it", async () => {
    const tripId = await crewedTripDaysAway(ctx);
    const open = await rollCallFaces(tripId);
    await cancelTrip(ctx, tripId);
    const closed = await rollCallFaces(tripId);

    expect(open.viewCancelled).toBeNull();
    expect(closed.viewCancelled).toBe("closed");
    expect(open.viewLists).toEqual([false, false]);
    expect(closed.viewLists).toEqual([true, true]);
    expect(open.banners).toEqual([null, null, null]);
    expect(closed.banners).toEqual(["closed", "closed", "closed"]);
    expect(open.lists).toEqual([false, false, false, false]);
    expect(closed.lists).toEqual([true, true, true, true]);
    expect(open.countPanels).toBe(1);
    expect(closed.countPanels).toBe(0);

    const guest = staffTranslator("en-US")("manifest.deck.guest");
    const crew = staffTranslator("en-US")("manifest.deck.crew");
    const roles = closed.records.map((record) => record.role);
    expect(roles).toContain(guest);
    expect(roles).toContain(crew);
    expect(open.records.map((record) => record.role)).toEqual(roles);
    for (const record of closed.records) {
      expect(record).toEqual({ role: record.role, buttons: 0, notCounted: true });
    }
    for (const record of open.records) expect(record.notCounted).toBe(false);
    expect(
      open.records.filter((record) => record.role === crew).every((record) => record.buttons === 1),
    ).toBe(true);
  });

  it("keeps every control when the count had begun before the cancel", async () => {
    const tripId = await crewedTripDaysAway(ctx);
    const [crewed] = await ctx.db
      .select({ personId: tripAssignments.personId })
      .from(tripAssignments)
      .where(eq(tripAssignments.tripId, tripId))
      .orderBy(tripAssignments.personId)
      .limit(1);
    if (!crewed) throw new Error("the crewed trip has no crew");
    const counted = await recordCrewRollCall(ctx.db, {
      shopId: ctx.shop.id,
      tripId,
      personId: crewed.personId,
      recordedByPersonId: (await ownerSurface(ctx)).session.user.personId,
      status: "not_boarded",
    });
    expect(counted.ok).toBe(true);
    const open = await rollCallFaces(tripId);
    await cancelTrip(ctx, tripId);
    const counting = await rollCallFaces(tripId);

    expect(counting.viewCancelled).toBe("still_counting");
    expect(counting.viewLists).toEqual([false, false]);
    expect(counting.banners).toEqual(["still_counting", "still_counting", "still_counting"]);
    expect(counting.lists).toEqual([false, false, false, false]);
    expect(counting.countPanels).toBe(open.countPanels);
    expect(counting.records.length).toBeGreaterThan(0);
    expect(counting.records).toEqual(open.records);
    expect(counting.records.some((record) => record.buttons > 0)).toBe(true);
  });
});
