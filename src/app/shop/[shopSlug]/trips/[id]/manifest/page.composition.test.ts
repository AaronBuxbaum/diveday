import { and, eq, ne, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import "@/test/fake-next-server";
import { recordCrewRollCall } from "@/db/boarding/manifests";
import { bookings, tripAssignments, tripsWithDeleted } from "@/db/schema";
import { LiveDeck } from "@/features/boarding/manifest-deck/LiveDeck";
import { staffTranslator } from "@/i18n/staff-messages";
import { withholdHeldSeatParticulars } from "@/lib/bookings/held-seat";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { drawnOf, elementOf, onlyDrawn } from "@/test/element-of";
import { elementsOf } from "@/test/server-tree";
import { redirectedTo } from "@/test/staff-session";
import { DeparturePaperIdentity } from "../_components/DeparturePaperIdentity";
import { TripPacket } from "../_components/packet/TripPacket";
import { BoatTabPaper } from "./_components/BoatTabPaper";
import { BoatTabSheet } from "./_components/BoatTabSheet";
import { CancelledRollCallBanner } from "./_components/CancelledRollCallBanner";
import { DeckCountPanel } from "./_components/DeckCount";
import { DeckDetails } from "./_components/DeckDetails";
import { DeckRollCall } from "./_components/DeckRollCall";
import { DockDesk } from "./_components/DockDesk";
import { ManifestPaper } from "./_components/ManifestPaper";
import { PrintedBoatPaper } from "./_components/PrintedBoatProcedure";
import { PrintedSoulsOnBoard } from "./_components/PrintedSoulsOnBoard";
import { type Context, expand, manifestPage, ownerSurface } from "./page.test-support";

const ctx = fileScopedShopContext();

import "@/test/harness";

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

const PAPER = new Set<unknown>([BoatTabPaper, ManifestPaper, DeckDetails]);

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
    const desks = drawnOf(expand(page, PAPER), DockDesk);
    expect(desks.map((desk) => desk.props.paper === true)).toEqual([true, false]);
    const packet = onlyDrawn(await packetPaper(tripId), DockDesk);
    expect(packet.props.paper).toBe(true);

    const { view } = onlyDrawn(page, DeckRollCall).props;
    const raw = view.departureManifest.divers.filter((seat) => seat.bookingId === held.bookingId);
    expect(raw).toHaveLength(1);
    const matched = firstRow(raw, "the held seat");
    expect(matched.identityWithheld).not.toBe(true);
    const particulars = [
      matched.email,
      matched.emergencyContactName,
      matched.emergencyContactPhone,
    ].filter((value): value is string => typeof value === "string" && value !== "");
    expect(particulars.length).toBeGreaterThan(0);

    for (const desk of [...desks, packet]) {
      const { seats } = desk.props;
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
      expect(seats).toEqual(
        view.departureManifest.divers.map((seat) => withholdHeldSeatParticulars(seat)),
      );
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

function liveDeckOf(deck: ReturnType<typeof onlyDrawn<Parameters<typeof DeckRollCall>[0]>>) {
  const { live } = elementOf(DeckRollCall(deck.props), LiveDeck).props;
  const { manifest } = deck.props.view;
  return {
    closed: live.closed,
    people: Object.keys(live.people).sort(),
    everyone: [
      ...manifest.divers.map((diver) => diver.bookingId),
      ...manifest.crew.map((member) => member.id),
    ].sort(),
  };
}

async function rollCallFaces(tripId: string) {
  const page = await manifestPage(ctx, tripId);
  const screen = expand(page, PAPER);
  const deck = onlyDrawn(page, DeckRollCall);
  const { view } = deck.props;
  const packet = await packetPaper(tripId);
  return {
    viewCancelled: view.cancelled,
    banners: [screen, packet].flatMap((tree) =>
      elementsOf(tree, CancelledRollCallBanner).map((banner) => banner.props.state),
    ),
    countPanels: elementsOf(screen, DeckCountPanel).length,
    deck: liveDeckOf(deck),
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
    expect(open.banners).toEqual([null, null, null]);
    expect(closed.banners).toEqual(["closed", "closed", "closed"]);
    expect(open.countPanels).toBe(1);
    expect(closed.countPanels).toBe(0);

    expect(open.deck.closed).toBe(false);
    expect(closed.deck).toEqual({ ...open.deck, closed: true });
    expect(closed.deck.people).toEqual(closed.deck.everyone);
    expect(closed.deck.people.length).toBeGreaterThan(2);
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
    expect(counting.banners).toEqual(["still_counting", "still_counting", "still_counting"]);
    expect(counting.countPanels).toBe(open.countPanels);
    expect(counting.deck).toEqual(open.deck);
    expect(counting.deck.closed).toBe(false);
  });
});

function paperAndScreen(page: unknown) {
  const { children } = onlyDrawn(page, DeparturePaperIdentity).props;
  if (!Array.isArray(children)) throw new Error("the page draws a sheet, then its screen");
  return children;
}

describe("the Boat tab's sheet beside its screen", () => {
  it("prints ManifestPaper from the screen's own view, inside the sheet, before the screen", async () => {
    const tripId = await crewedTripDaysAway(ctx);
    const page = await manifestPage(ctx, tripId, { checkpoint: "after_dive_1" });
    const [paper, screen] = paperAndScreen(page);
    const { view } = onlyDrawn(screen, DeckRollCall).props;
    expect(view.checkpoint).toBe("after_dive_1");
    const drawn = onlyDrawn(paper, BoatTabPaper);
    for (const key of [
      "checkpoint",
      "cancelled",
      "manifest",
      "rollCall",
      "boatPaper",
      "stage",
    ] as const)
      expect(drawn.props[key], key).toBe(view[key]);

    const sheet = onlyDrawn(expand(paper, new Set([BoatTabPaper])), BoatTabSheet);
    const printed = onlyDrawn(sheet.props.children, ManifestPaper).props;
    const idPrefix = `${tripId}-sheet`;
    expect(printed.manifest).toBe(view.manifest);
    expect(printed.rollCall).toEqual({
      divers: { ...view.rollCall.divers, idPrefix },
      crew: { ...view.rollCall.crew, idPrefix },
    });
  });

  it("draws no print-only copy on the screen", async () => {
    const tripId = await crewedTripDaysAway(ctx);
    const page = await manifestPage(ctx, tripId);
    const [paper, screen] = paperAndScreen(page);
    const copies = (tree: unknown) =>
      [PrintedSoulsOnBoard, PrintedBoatPaper].map(
        (copy) => elementsOf(expand(tree, PAPER), copy).length,
      );
    expect(copies(paper)).toEqual([1, 1]);
    expect(copies(screen)).toEqual([0, 0]);
  });
});
