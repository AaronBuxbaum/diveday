import { afterEach, describe, expect, it, vi } from "vitest";
import "@/test/harness";
import "@/test/fake-next-server";
import { JsonLd } from "@/components/JsonLd";
import {
  issueBookingCapability,
  verifyBookingCapability,
} from "@/db/bookings/booking-capabilities";
import { getBookingForTrip } from "@/db/bookings/bookings";
import { shops, tripRequirements } from "@/db/schema";
import { getShopReviewAggregate } from "@/features/after-the-dive/reviews";
import { issueBookingHandoff, readKnownDiver } from "@/features/bookings/booking-handoff";
import { diverCrewWithAway } from "@/features/crew-and-boats/crew-away-diver";
import { mustExist } from "@/lib/platform/must-exist";
import { fileScopedShopContext } from "@/test/db";
import { anElement, callComponent, onlyDrawn } from "@/test/element-of";
import { insertBooking, insertCourse, insertPerson, insertTrip } from "@/test/rows";
import { elementsOf, everyElement } from "@/test/server-tree";
import EmbeddedTripPage from "../../embed/trip/[id]/page";
import { BookSpotSection } from "./_components/BookSpotSection";
import { EmbedBookedNotice } from "./_components/EmbedBookedNotice";
import { TripBookingSlot } from "./_components/TripBookingSlot";
import { TripSupportingDetails } from "./_components/TripDaySections";
import { TripFullSection } from "./_components/TripFullSection";
import { TripDetailPage } from "./TripDetail";

vi.mock("@/features/platform/render-connection", () => ({
  connectionForRoute: vi.fn(async () => undefined),
}));
vi.mock("@/db/bookings/booking-capabilities", async (original) => {
  const real = await original<typeof import("@/db/bookings/booking-capabilities")>();
  return { ...real, verifyBookingCapability: vi.fn(real.verifyBookingCapability) };
});
vi.mock("@/db/bookings/bookings", async (original) => {
  const real = await original<typeof import("@/db/bookings/bookings")>();
  return { ...real, getBookingForTrip: vi.fn(real.getBookingForTrip) };
});
vi.mock("@/features/after-the-dive/reviews", async (original) => {
  const real = await original<typeof import("@/features/after-the-dive/reviews")>();
  return { ...real, getShopReviewAggregate: vi.fn(real.getShopReviewAggregate) };
});
vi.mock("@/features/bookings/booking-handoff", async (original) => {
  const real = await original<typeof import("@/features/bookings/booking-handoff")>();
  return { ...real, readKnownDiver: vi.fn(real.readKnownDiver) };
});
vi.mock("@/features/crew-and-boats/crew-away-diver", async (original) => {
  const real = await original<typeof import("@/features/crew-and-boats/crew-away-diver")>();
  return { ...real, diverCrewWithAway: vi.fn(real.diverCrewWithAway) };
});

const ctx = fileScopedShopContext();

afterEach(() => vi.clearAllMocks());

type Page = Parameters<typeof TripDetailPage>[0];
type Search = Awaited<Page["searchParams"]>;

/** The page's own tree, and what stands in it where a booking goes. */
async function opened(tripId: string, search: Search = {}, isEmbed = false) {
  const page = callComponent(
    anElement(
      await TripDetailPage({
        params: Promise.resolve({ shopSlug: ctx.shop.slug, id: tripId }),
        searchParams: Promise.resolve(search),
        isEmbed,
      }),
    ),
  );
  return { page, slot: callComponent(anElement(onlyDrawn(page, TripBookingSlot))) };
}

const formContext = (slot: unknown) => onlyDrawn(slot, BookSpotSection).props.context;

async function bookedSeat(tripId: string) {
  const person = await insertPerson(ctx.db, ctx.shop.id, {
    fullName: "Priya Nair",
    email: "priya@example.com",
  });
  return insertBooking(ctx.db, { shopId: ctx.shop.id, tripId, personId: person.id });
}

describe("what the trip asks of a diver", () => {
  it("is said on a charter, and left to the course on a course session", async () => {
    const course = await insertCourse(ctx.db, { shopId: ctx.shop.id });
    const charter = await insertTrip(ctx.db, ctx.shop.id);
    const session = await insertTrip(ctx.db, ctx.shop.id, { courseId: course.id });
    for (const { id } of [charter, session]) {
      await ctx.db.insert(tripRequirements).values({
        tripId: id,
        shopId: ctx.shop.id,
        minimumCertificationLevel: "advanced_open_water",
      });
    }
    expect(formContext((await opened(charter.id)).slot).requirement).toMatch(/Advanced/);
    expect(formContext((await opened(session.id)).slot).requirement).toBeNull();
  });
});

describe("the booking a `?booking=` link names", () => {
  it("is confirmed in the frame, off the link this server issued", async () => {
    const trip = await insertTrip(ctx.db, ctx.shop.id);
    const booking = await bookedSeat(trip.id);
    const issued = mustExist(
      await issueBookingCapability(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: booking.id,
        purpose: "confirm",
      }),
      "a confirm link",
    );
    const { slot } = await opened(trip.id, { booking: issued.token }, true);
    expect(onlyDrawn(slot, EmbedBookedNotice).props.confirmed.booking.id).toBe(booking.id);
  });

  it("is never read off a booking id or a guess", async () => {
    const trip = await insertTrip(ctx.db, ctx.shop.id);
    const booking = await bookedSeat(trip.id);
    const { slot } = await opened(trip.id, { booking: booking.id }, true);
    onlyDrawn(slot, BookSpotSection);
    expect(getBookingForTrip).not.toHaveBeenCalled();
  });

  it("is not looked at outside the frame", async () => {
    const trip = await insertTrip(ctx.db, ctx.shop.id);
    const { slot } = await opened(trip.id, { booking: "anything" });
    onlyDrawn(slot, BookSpotSection);
    expect(verifyBookingCapability).not.toHaveBeenCalled();
    expect(getBookingForTrip).not.toHaveBeenCalled();
  });
});

describe("the frame", () => {
  it("is the trip page with its embed switch on", async () => {
    await ctx.db.update(shops).set({ embedsEnabled: true });
    const trip = await insertTrip(ctx.db, ctx.shop.id);
    const params = Promise.resolve({ shopSlug: ctx.shop.slug, id: trip.id });
    const page = await EmbeddedTripPage({ params, searchParams: Promise.resolve({}) });
    expect(onlyDrawn(page, TripDetailPage).props.isEmbed).toBe(true);
  });

  it("leaves the structured data and the shop's rating to the page itself", async () => {
    const trip = await insertTrip(ctx.db, ctx.shop.id);
    expect(elementsOf((await opened(trip.id)).page, JsonLd)).toHaveLength(1);
    expect(getShopReviewAggregate).toHaveBeenCalled();
    vi.mocked(getShopReviewAggregate).mockClear();
    expect(elementsOf((await opened(trip.id, {}, true)).page, JsonLd)).toEqual([]);
    expect(getShopReviewAggregate).not.toHaveBeenCalled();
  });
});

describe("the crew a diver is told about", () => {
  it("is read with the away mark, as /ready reads it", async () => {
    const trip = await insertTrip(ctx.db, ctx.shop.id);
    const crew: [] = [];
    vi.mocked(diverCrewWithAway).mockResolvedValueOnce(crew);
    const { page } = await opened(trip.id);
    const readings = everyElement(page)
      .filter(({ props }) => "profiles" in props && "view" in props)
      .map((element) => onlyDrawn(callComponent(element), TripSupportingDetails).props.crew);
    expect(readings).toEqual([crew]);
    expect(readings[0]).toBe(crew);
  });
});

describe("the known diver's facts", () => {
  const handoffOf = async (bookingId: string) =>
    mustExist(await issueBookingHandoff(ctx.db, { shopId: ctx.shop.id, bookingId }), "a handoff")
      .token;

  it("open the form through the diver's own handoff", async () => {
    const booking = await bookedSeat((await insertTrip(ctx.db, ctx.shop.id)).id);
    const next = await insertTrip(ctx.db, ctx.shop.id);
    const { slot } = await opened(next.id, { handoff: await handoffOf(booking.id) });
    expect(formContext(slot).knownDiver?.lead.email).toBe("priya@example.com");
  });

  it("are not read on an embed, nor for a handoff given twice, and a dead one draws no panel", async () => {
    const booking = await bookedSeat((await insertTrip(ctx.db, ctx.shop.id)).id);
    const next = await insertTrip(ctx.db, ctx.shop.id);
    const token = await handoffOf(booking.id);
    expect(
      formContext((await opened(next.id, { handoff: token }, true)).slot).knownDiver,
    ).toBeNull();
    const twice = await opened(next.id, { handoff: [token, token] });
    expect(formContext(twice.slot).knownDiver).toBeNull();
    expect(readKnownDiver).not.toHaveBeenCalled();

    const dead = await opened(next.id, { handoff: "dead" });
    expect(readKnownDiver).toHaveBeenCalledOnce();
    expect(formContext(dead.slot).knownDiver).toBeNull();
  });
});

describe("the trip the booking form is handed", () => {
  const PUBLIC_FACTS = ["booked", "capacity", "course", "plannedDives"];

  it("is the departure's public facts at both client doors, never the row", async () => {
    const open = await insertTrip(ctx.db, ctx.shop.id);
    const context = formContext((await opened(open.id)).slot);
    expect(Object.keys(context.trip).sort()).toEqual(PUBLIC_FACTS);

    const full = await insertTrip(ctx.db, ctx.shop.id, { capacity: 1 });
    await bookedSeat(full.id);
    const { slot } = await opened(full.id);
    expect(Object.keys(onlyDrawn(slot, TripFullSection).props.trip).sort()).toEqual(PUBLIC_FACTS);
  });
});
