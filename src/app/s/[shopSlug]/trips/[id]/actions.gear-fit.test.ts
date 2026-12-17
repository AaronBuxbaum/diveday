import { and, eq, inArray } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  peopleWithRemoved,
  rentalFitProfiles,
  shops,
  tripsWithDeleted,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips-create";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";

/**
 * **The checkout's gear ticks write the fit only of the diver the seat is for.**
 *
 * `bookSpot` persists each party member's priced gear as their rental fit the
 * moment the seat exists (ADR 20260801-checkout-upsells-rental-gear). Another
 * name on an existing diver's email is another diver on a shared inbox
 * (H-20260724-one-person-per-email), on a record of their
 * own, so a rented wetsuit ticked there never clears the matched diver's
 * `dives_dry` and, with it, the drysuit weight check on every later trip
 * (`security-reviewer`, layer 2 of the H-20260916-rental-fit-describe-shop work).
 *
 * The real action on a real database, asserting rows: only the framework edge
 * (`next/*`), the request's IP and locale and the app's public URL are
 * stubbed. Stripe has no key here, so the checkout declines to start and the
 * diver lands on the trip page; the gear is written before that.
 */

const ctx = fileScopedShopContext();

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((path: string) => {
    throw new Error(`REDIRECT:${path}`);
  }),
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({ get: () => undefined })),
  headers: vi.fn(async () => new Headers()),
}));
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn() };
});
vi.mock("@/lib/messages/notifications", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/messages/notifications")>();
  return { ...actual, publicAppUrl: vi.fn(() => "https://diveday.test") };
});
vi.mock("@/lib/platform/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("@/i18n/request", () => ({
  requestLocale: vi.fn(async () => "en-US" as const),
  requestFirstHandLocale: vi.fn(async () => "en-US" as const),
}));
vi.mock("@/lib/platform/request-ip", () => ({ clientIp: vi.fn(async () => "203.0.113.7") }));

vi.mock("./_lib/pay-at-booking", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./_lib/pay-at-booking")>();
  return { payAtBookingFor: vi.fn(actual.payAtBookingFor) };
});

const { getDb } = await import("@/db/client");
const { bookSpot } = await import("./actions");
const { readTripPage } = await import("./_lib/page-reads");
const { payAtBookingFor } = await import("./_lib/pay-at-booking");

const ACCOUNT = "acct_gear_fit";
const EMAIL = "dana@example.com";

/**
 * The seeded shop, made to price a wetsuit online and take cards, with one
 * paid departure and Dana already on file as a dry diver.
 */
async function gearShop(db: AppDb, shopId: string) {
  vi.mocked(getDb).mockResolvedValue(db);
  await db
    .update(shops)
    .set({
      rentalItems: ["bcd", "wetsuit", "drysuit"],
      rentalPricing: {
        setCents: null,
        perItemCents: { bcd: 1500, wetsuit: 1200 },
        nitroxCents: null,
      },
      passThroughFee: null,
    })
    .where(eq(shops.id, shopId));
  await upsertShopStripeAccount(db, shopId, ACCOUNT);
  await setShopStripeAccountStatus(db, ACCOUNT, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const now = nowDate();
  const trip = await createTrip(db, {
    shopId,
    title: "Gear-Fit Two-Tank",
    startsAt: new Date(now.getTime() + 72 * HOUR_MS),
    endsAt: new Date(now.getTime() + 76 * HOUR_MS),
    capacity: 12,
    plannedDives: 2,
    priceCents: 9_000,
  });
  if (!trip) throw new Error("test trip could not be created");
  const [dana] = await db
    .insert(peopleWithRemoved)
    .values({ shopId, fullName: "Dry Dana", email: EMAIL })
    .returning({ id: peopleWithRemoved.id });
  await db
    .insert(rentalFitProfiles)
    .values({ shopId, personId: dana.id, rentsDrysuit: true, divesDry: true });
  return { tripId: trip.id, danaId: dana.id };
}

/**
 * Book one seat as `fullName` on `email` (Dana's by default), ticking a rented
 * wetsuit unless told not to, and a rented BCD or nitrox when asked.
 */
async function book(
  shopSlug: string,
  tripId: string,
  fullName: string,
  options: { email?: string; bcd?: boolean; wetsuit?: boolean; nitrox?: boolean } = {},
) {
  const form = new FormData();
  form.set("partySize", "1");
  form.set("fullName-0", fullName);
  form.set("email-0", options.email ?? EMAIL);
  if (options.wetsuit ?? true) form.set("gear-0-wetsuit", "on");
  if (options.bcd) form.set("gear-0-bcd", "on");
  if (options.nitrox) form.set("nitrox-0", "on");
  // The action ends in a redirect, which the mock throws.
  await bookSpot({ shopSlug, tripId, embed: false }, {}, form)
    .then(() => undefined)
    .catch((error: unknown) => {
      if (!(error instanceof Error && error.message.startsWith("REDIRECT:"))) throw error;
    });
}

async function fitOf(db: AppDb, shopId: string, personId: string) {
  const [fit] = await db
    .select()
    .from(rentalFitProfiles)
    .where(and(eq(rentalFitProfiles.shopId, shopId), eq(rentalFitProfiles.personId, personId)));
  return fit;
}

async function seatOf(db: AppDb, tripId: string, personId: string) {
  const [seat] = await db
    .select({
      paidRentalKinds: bookings.paidRentalKinds,
      identityUnconfirmedAt: bookings.identityUnconfirmedAt,
    })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), eq(bookings.personId, personId)));
  return seat;
}

describe("gear ticked at checkout", () => {
  it("writes a shared inbox's other diver's fit onto their own record, never the matched diver's", async () => {
    const { db, shop } = ctx;
    const { tripId, danaId } = await gearShop(db, shop.id);

    await book(shop.slug, tripId, "Somebody Else");

    expect(await seatOf(db, tripId, danaId), "no seat attached to Dana").toBeUndefined();
    // Dana's standing fit is untouched: still dry, still a drysuit, no wetsuit.
    expect(await fitOf(db, shop.id, danaId)).toMatchObject({
      divesDry: true,
      rentsDrysuit: true,
      rentsWetsuit: false,
    });
    const [own] = await db
      .select({ personId: bookings.personId, paidRentalKinds: bookings.paidRentalKinds })
      .from(bookings)
      .where(eq(bookings.tripId, tripId));
    if (!own) throw new Error("the booker's seat is missing");
    expect(own.personId).not.toBe(danaId);
    expect(own.paidRentalKinds).toEqual(["wetsuit"]);
    expect(await fitOf(db, shop.id, own.personId)).toMatchObject({ rentsWetsuit: true });
  });

  it("records the fit of a diver the booking is sure of", async () => {
    // The control: the same post under the name on file reaches Dana's fit.
    const { db, shop } = ctx;
    const { tripId, danaId } = await gearShop(db, shop.id);

    await book(shop.slug, tripId, "Dry Dana");

    expect((await seatOf(db, tripId, danaId))?.identityUnconfirmedAt).toBeNull();
    expect(await fitOf(db, shop.id, danaId)).toMatchObject({
      divesDry: false,
      rentsWetsuit: true,
      rentsDrysuit: false,
    });
  });
});

/**
 * **What the card is charged for gear, read off the checkout itself**. Stripe is faked at its HTTP
 * edge: a test key, and a `fetch` that
 * records each Checkout Session request and answers it as Stripe would. The
 * per-seat `gear_cents` snapshot is the checkout total's gear half.
 */
function fakeStripe() {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_gear_fit");
  const sessions: URLSearchParams[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL, init?: RequestInit) => {
      if (!String(url).startsWith("https://api.stripe.com/v1/checkout/sessions")) {
        return new Response("{}", { status: 404 });
      }
      const body = new URLSearchParams(String(init?.body ?? ""));
      sessions.push(body);
      let total = 0;
      for (let index = 0; body.has(`line_items[${index}][quantity]`); index++) {
        total +=
          Number(body.get(`line_items[${index}][price_data][unit_amount]`)) *
          Number(body.get(`line_items[${index}][quantity]`));
      }
      const id = `cs_gear_${sessions.length}`;
      return Response.json({
        id,
        status: "open",
        payment_status: "unpaid",
        url: `https://checkout.stripe.com/c/pay/${id}`,
        amount_total: total,
        expires_at: Math.floor(nowDate().getTime() / 1000) + 3600,
      });
    }),
  );
  return {
    sessions,
    lineNames: () =>
      sessions.flatMap((body) =>
        [...body.entries()]
          .filter(([key]) => key.endsWith("[price_data][product_data][name]"))
          .map(([, name]) => name),
      ),
  };
}

async function gearCentsOn(db: AppDb, tripId: string) {
  const seats = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(eq(bookings.tripId, tripId));
  return db
    .select({ gearCents: checkoutBookingsOfEitherPurpose.gearCents })
    .from(checkoutBookingsOfEitherPurpose)
    .where(
      inArray(
        checkoutBookingsOfEitherPurpose.bookingId,
        seats.map((seat) => seat.id),
      ),
    );
}

describe("gear on a course whose fee includes it", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("charges the card for the gear ticked on an ordinary departure", async () => {
    // The control: the harness below sees a rental charge when there is one.
    const { db, shop } = ctx;
    const { tripId } = await gearShop(db, shop.id);
    const stripe = fakeStripe();

    await book(shop.slug, tripId, "Wren Charter", { email: "wren@example.com", bcd: true });

    expect(stripe.sessions).toHaveLength(1);
    expect(stripe.lineNames()).toContain("Rental gear");
    expect(await gearCentsOn(db, tripId)).toEqual([{ gearCents: 1_500 + 1_200 }]);
  });

  it("names a nitrox-only charge as nitrox, not as rental gear", async () => {
    // Domain review of #2795: a student on a gear-included course who only
    // ticks nitrox must not read "Rental gear" on a card statement.
    const { db, shop } = ctx;
    const { tripId } = await gearShop(db, shop.id);
    await db
      .update(shops)
      .set({
        rentalItems: ["bcd", "wetsuit", "drysuit", "nitrox"],
        rentalPricing: {
          setCents: null,
          perItemCents: { bcd: 1500, wetsuit: 1200 },
          nitroxCents: 900,
        },
      })
      .where(eq(shops.id, shop.id));
    const stripe = fakeStripe();

    await book(shop.slug, tripId, "Nia Nitrox", {
      email: "nia@example.com",
      wetsuit: false,
      nitrox: true,
    });

    expect(stripe.lineNames()).toContain("Nitrox fills");
    expect(stripe.lineNames()).not.toContain("Rental gear");
  });

  it("charges no rental on a gear-included course session, whatever the post ticks", async () => {
    const { db, shop } = ctx;
    await gearShop(db, shop.id);
    // The seed's Discover Scuba session: its course includes the gear, and its
    // instructor is already on the crew.
    const [session] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(
        and(
          eq(tripsWithDeleted.shopId, shop.id),
          eq(tripsWithDeleted.title, "Discover Scuba — Pool & Reef"),
        ),
      );
    expect(session, "the seeded Discover Scuba session").toBeDefined();
    const stripe = fakeStripe();
    const email = "nora.student@example.com";

    // A hand-built post: the form offers neither box on this session.
    await book(shop.slug, session.id, "Nora Student", { email, bcd: true });

    expect(stripe.sessions, "the course fee still goes to checkout").toHaveLength(1);
    expect(stripe.lineNames()).not.toContain("Rental gear");
    expect(await gearCentsOn(db, session.id)).toEqual([{ gearCents: 0 }]);
    // Nothing written as the student's fit either: `/ready` asks for the
    // scuba unit's sizes from a blank form, not from "rents nothing".
    const [student] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.email, email)));
    expect(await fitOf(db, shop.id, student.id)).toBeUndefined();
    const [seat] = await db
      .select({ paidRentalKinds: bookings.paidRentalKinds })
      .from(bookings)
      .where(and(eq(bookings.tripId, session.id), eq(bookings.personId, student.id)));
    expect(seat?.paidRentalKinds).toEqual([]);
  });
});

async function pageSaysPayAtBooking(db: AppDb, shopId: string, tripId: string) {
  const [shop] = await db.select().from(shops).where(eq(shops.id, shopId));
  const page = await readTripPage(db, shop, {
    tripId,
    isEmbed: false,
    bookingToken: undefined,
    interestId: undefined,
    handoffToken: null,
    payDue: false,
    session: Promise.resolve(null) as never,
    now: nowDate(),
  });
  return page?.payment.payAtBooking;
}

async function rentalsBookedBy(db: AppDb, tripId: string, email: string) {
  const [seat] = await db
    .select({ paidRentalKinds: bookings.paidRentalKinds })
    .from(bookings)
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.tripId, tripId), eq(peopleWithRemoved.email, email)));
  return seat?.paidRentalKinds;
}

describe("pay at booking, as the trip page and the booking action both ask it", () => {
  function ruleAnswers(payAtBooking: boolean) {
    const answer = { stripeAccount: null, payAtBooking };
    vi.mocked(payAtBookingFor).mockResolvedValueOnce(answer).mockResolvedValueOnce(answer);
  }

  it("follows a no from the rule on a shop whose account can take a card", async () => {
    const { db, shop } = ctx;
    const { tripId } = await gearShop(db, shop.id);
    expect(await pageSaysPayAtBooking(db, shop.id, tripId)).toBe(true);

    ruleAnswers(false);
    expect(await pageSaysPayAtBooking(db, shop.id, tripId)).toBe(false);
    await book(shop.slug, tripId, "Rule Says No", { email: "no@example.com" });
    expect(await rentalsBookedBy(db, tripId, "no@example.com")).toEqual([]);
  });

  it("follows a yes from the rule on a shop whose account cannot take a card", async () => {
    const { db, shop } = ctx;
    const { tripId } = await gearShop(db, shop.id);
    await setShopStripeAccountStatus(db, ACCOUNT, {
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: true,
    });
    expect(await pageSaysPayAtBooking(db, shop.id, tripId)).toBe(false);

    ruleAnswers(true);
    expect(await pageSaysPayAtBooking(db, shop.id, tripId)).toBe(true);
    await book(shop.slug, tripId, "Rule Says Yes", { email: "yes@example.com" });
    expect(await rentalsBookedBy(db, tripId, "yes@example.com")).toEqual(["wetsuit"]);
  });
});
