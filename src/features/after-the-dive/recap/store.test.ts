import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issueShopCard } from "@/db/boarding/readiness";
import { createBookingParty } from "@/db/bookings/bookings";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookings,
  executedDives,
  notificationDeliveries,
  peopleWithRemoved,
  priorVisits,
  tripsWithDeleted,
} from "@/db/schema/index";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { setShopReviewUrl } from "@/db/shop-setup/shops";
import { reseedShopMoneyInCurrency } from "@/db/shop-setup/shops.test-support";
import { createTrip, getTripRoster, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { recordCourseNextStep } from "@/features/training/course-next-step";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import { nowDate } from "@/lib/time/clock";
import { calledOffColumns } from "@/test/called-off";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { fakeEmail, fakeSms } from "@/test/fakes";
import { insertCard, insertEach } from "@/test/rows";
import { wholeCards } from "@/test/whole-card";
import { sendDueRecaps, sendTripRecaps } from "@/test/words-wiring";
import { bookingsLeftAtTheDock } from "./recap-dock.store";
import { hasSentTripRecap } from "./recap-send.store";
import { getRecapPageData, getRecapPageState } from "./store";
import { recapFixtureContext } from "./store.test-support";

const ORIGIN = "https://diveday.test";

const recapContext = (
  source: Awaited<ReturnType<typeof seededShopContext>> = ctx,
  diver?: { fullName: string; email: string },
) => recapFixtureContext(source, diver);

const rowsFor = (db: Awaited<ReturnType<typeof recapContext>>["db"], bookingId: string) =>
  db.select().from(notificationDeliveries).where(eq(notificationDeliveries.bookingId, bookingId));

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

describe("getRecapPageData", () => {
  it("returns the diver, the sites dived, and the trip for a live booking", async () => {
    const { db, bookingId } = await recapContext();
    const data = await getRecapPageData(db, bookingId);
    expect(data).not.toBeNull();
    if (!data) return;
    expect(data.diverName).toBe("Rae Recap");
    expect(data.trip.title).toContain("Two-Tank Reef");
    expect(data.sites.length).toBeGreaterThan(0);
    // Sites are de-duplicated by name — a two-tank day on one site reads once.
    expect(new Set(data.sites.map((s) => s.name)).size).toBe(data.sites.length);
  });

  it("returns null for a canceled booking — a canceled diver never dived", async () => {
    const { db, bookingId } = await recapContext();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId));
    expect(await getRecapPageData(db, bookingId)).toBeNull();
  });

  it("returns null for an unknown booking", async () => {
    const { db } = await recapContext();
    expect(await getRecapPageData(db, "00000000-0000-0000-0000-000000000000")).toBeNull();
  });

  it("returns null for a no-show — a no-show never dived, same as a canceled booking (Codex finding)", async () => {
    const { db, shop, bookingId } = await recapContext();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    await setShopStripeAccountStatus(db, "acct_test", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    await setShopReviewUrl(db, shop.id, "https://g.page/r/blue-mantis/review");
    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingId));

    expect(await getRecapPageData(db, bookingId)).toBeNull();
  });

  it("returns null for a canceled departure, whose bookings stay active by design (review, 2026-08-28)", async () => {
    const { db, reef, bookingId } = await recapContext();
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, reef.id));

    // The booking itself is untouched: this is the shape a blow-out leaves.
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(booking?.status).toBe("booked");
    expect(await getRecapPageData(db, bookingId)).toBeNull();
  });

  it("counts a blown-out departure as no dive day at all", async () => {
    const { db, shop, reef, bookingId } = await recapContext();
    // **Booked ahead, then moved into the past — the order life puts them in.**
    // `visitCount` counts the diver's dive days *up to* the departure the recap
    // is for, so the second day has to sit before the reef trip. But the reef
    // trip is itself still ahead of the frozen clock (that is what makes it
    // bookable in `recapContext`), so a departure 24 hours earlier is in the
    // past, and `createBookingParty` refuses one — `trip_unavailable`, the
    // standing one-hour buffer. So: create it where a diver could actually book
    // it, take the seat, and then let the day pass.
    const dayAfter = new Date(reef.startsAt.getTime() + 24 * 60 * 60 * 1000);
    const other = await createTrip(db, {
      shopId: shop.id,
      title: "First-Timer Two-Tank",
      startsAt: dayAfter,
      endsAt: new Date(dayAfter.getTime() + 3 * 60 * 60 * 1000),
      capacity: 12,
      plannedDives: 2,
    });
    if (!other) throw new Error("test setup: the second departure could not be created");

    // The same diver on that earlier departure — `createBookingParty` resolves
    // a person by (shop, email), so this is one diver holding two seats.
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: other.id,
        fullName: "Rae Recap",
        email: "recap-rae@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);

    // The day passes. Only the departure moves — the booking is untouched,
    // which is the shape a diver's history actually has.
    const dayBefore = new Date(reef.startsAt.getTime() - 24 * 60 * 60 * 1000);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: dayBefore, endsAt: new Date(dayBefore.getTime() + 3 * 60 * 60 * 1000) })
      .where(eq(tripsWithDeleted.id, other.id));

    // Two seats, two live departures, two days.
    expect((await getRecapPageData(db, bookingId))?.visitCount).toBe(2);

    // The captain calls the other one off. Nothing about the booking changes
    // — that is the whole point of the cascade — and until this fix the count
    // kept the day anyway, while the *imported* half of the same merge already
    // refused one (`priorVisitStanding(...) !== "did_not_happen"`).
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, other.id));

    // Their real first dive day, and the one the "First dive day" stamp exists
    // for: `visitMilestone` is exact equality on {1, 10, 25, 50, 100}, so a
    // phantom day does not blur a milestone — it skips it permanently.
    expect((await getRecapPageData(db, bookingId))?.visitCount).toBe(1);

    // …unless the crew logged a dive on it before the call (H-20260916-may-diveday-assert-about):
    // a logged dive is the same affirmative evidence the counter's
    // name-match prompt and the fly-safe advisory already trust, so the
    // diver's own count may not refuse a day the counter names.
    const [logged] = await db
      .insert(executedDives)
      .values({ shopId: shop.id, tripId: other.id, diveNumber: 1 })
      .returning({ id: executedDives.id });
    if (!logged) throw new Error("test setup: the logged dive was not written");
    expect((await getRecapPageData(db, bookingId))?.visitCount).toBe(2);

    // A deleted log speaks for nothing.
    await db
      .update(executedDives)
      .set({ deletedAt: nowDate() })
      .where(eq(executedDives.id, logged.id));
    expect((await getRecapPageData(db, bookingId))?.visitCount).toBe(1);

    // And a no-show on that day has no escape, logged dives or not.
    await db.update(executedDives).set({ deletedAt: null }).where(eq(executedDives.id, logged.id));
    await db
      .update(bookings)
      .set({ status: "no_show" })
      .where(and(eq(bookings.tripId, other.id), eq(bookings.shopId, shop.id)));
    expect((await getRecapPageData(db, bookingId))?.visitCount).toBe(1);
  });

  it("still counts a day the roll call left them ashore while the seat stayed booked", async () => {
    // **Pinned as it stands, not as settled**. `diveDay()` reads the seat's
    // status and the departure's,
    // never the roll call: a seat the crew recorded `not_boarded` at the dock
    // and nobody then marked `no_show` is still `booked`, so the day counts.
    // Only the fly-safe reader consults the roll call, and only to *add* a
    // day a later desk word struck. If this should change, it changes in
    // `src/db/trips/dive-days.ts` for every reader at once, and this test with it.
    const { db, shop, reef, bookingId } = await recapContext();
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("no staff");
    const dayAfter = new Date(reef.startsAt.getTime() + 24 * 60 * 60 * 1000);
    const other = await createTrip(db, {
      shopId: shop.id,
      title: "Left-Ashore Two-Tank",
      startsAt: dayAfter,
      endsAt: new Date(dayAfter.getTime() + 3 * 60 * 60 * 1000),
      capacity: 12,
      plannedDives: 2,
    });
    if (!other) throw new Error("test setup: the second departure could not be created");
    const party = await createBookingParty(db, [
      {
        actor: "staff",
        shopId: shop.id,
        tripId: other.id,
        fullName: "Rae Recap",
        email: "recap-rae@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    const seat = party.bookings[0]?.bookingId;
    if (!seat) throw new Error("party booking missing");
    const dayBefore = new Date(reef.startsAt.getTime() - 24 * 60 * 60 * 1000);
    await db
      .update(tripsWithDeleted)
      .set({ startsAt: dayBefore, endsAt: new Date(dayBefore.getTime() + 3 * 60 * 60 * 1000) })
      .where(eq(tripsWithDeleted.id, other.id));
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: other.id,
      bookingId: seat,
      recordedByPersonId: staff.person.id,
      status: "not_boarded",
      checkpoint: "departure",
      occurredAt: dayBefore,
    });

    const [stored] = await db.select().from(bookings).where(eq(bookings.id, seat));
    expect(stored?.status).toBe("booked");
    expect((await getRecapPageData(db, bookingId))?.visitCount).toBe(2);
  });

  it("hides tipping for a phone-only diver — startTipCheckout has no email to hand Stripe (Codex finding)", async () => {
    const { db, shop, bookingId } = await recapContext();
    await upsertShopStripeAccount(db, shop.id, "acct_test");
    await setShopStripeAccountStatus(db, "acct_test", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    if (!booking) throw new Error("test setup: booking missing");
    await db
      .update(peopleWithRemoved)
      .set({ email: null })
      .where(eq(peopleWithRemoved.id, booking.personId));

    const data = await getRecapPageData(db, bookingId);
    expect(data?.canTip).toBe(false);
  });

  it("reads the shop's own currency, not the connected account's (task 35, superseding task 60)", async () => {
    const { db, shop, bookingId } = await recapContext();
    expect((await getRecapPageData(db, bookingId))?.currency).toBe("usd");

    await reseedShopMoneyInCurrency(db, shop.id, "eur");
    expect((await getRecapPageData(db, bookingId))?.currency).toBe("eur");

    // Stripe reporting something else for the connected account is advisory
    // (`stripeCurrencyMismatch` surfaces it in settings) and never overrides
    // what the shop declared — reading `default_currency` here would let one
    // booking be quoted in two currencies across its own pages.
    await upsertShopStripeAccount(db, shop.id, "acct_usd");
    await setShopStripeAccountStatus(db, "acct_usd", {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
      defaultCurrency: "usd",
    });
    expect((await getRecapPageData(db, bookingId))?.currency).toBe("eur");

    // A zero-decimal currency reaches the page as itself, undivided.
    await reseedShopMoneyInCurrency(db, shop.id, "jpy");
    expect((await getRecapPageData(db, bookingId))?.currency).toBe("jpy");
  });

  it("includes keepsake dive record details: boat, crew, depths, and visitCount", async () => {
    const { db, shop, bookingId } = await recapContext();
    const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    if (!booking) throw new Error("test setup: booking missing");

    // Add a prior visit from before DiveDay
    await db.insert(priorVisits).values({
      shopId: shop.id,
      personId: booking.personId,
      visitedOn: "2024-05-10",
      title: "Earlier Dive",
      statusLabel: "completed",
      dedupeKey: "test-dedupe-1",
      importedAt: nowDate(),
    });

    const data = await getRecapPageData(db, bookingId);
    expect(data).not.toBeNull();
    if (!data) return;

    expect(data.visitCount).toBe(2);
    expect(Array.isArray(data.trip.crew)).toBe(true);
    expect(data.sites.length).toBeGreaterThan(0);
  });
});

/**
 * The dead-link tier, decided in `src/features/after-the-dive/recap/store.ts` rather than in the page, so
 * no branch up there can widen what a dead recap URL discloses (ADR 20260827-first-light).
 */
/**
 * **A recap never implies a credential nobody issued** (delight reports D36 and D45).
 *
 * The reader may print a certification only for a row this shop issued, from
 * *this* departure, standing as verified. The four negatives below are the
 * whole guard: a self-declared card, a pending one, an imported one, and a
 * verified one issued from a different session each leave the recap saying
 * plainly that nothing was recorded.
 */
describe("the course recap's certification", () => {
  async function courseSessionContext() {
    const { db, shop } = ctx;
    const all = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const session = all.find((trip) => trip.title.startsWith("Advanced Open Water Diver"));
    if (!session) throw new Error("the seeded shop is missing its course session");
    const [student] = await getTripRoster(db, shop.id, session.id);
    if (!student) throw new Error("the seeded course session has an empty roster");
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("the seeded shop has no staff");
    return {
      db,
      shop,
      session,
      bookingId: student.booking.id,
      personId: student.person.id,
      instructorId: staff.person.id,
    };
  }

  it("names the course and records no certification until one is issued", async () => {
    const { db, bookingId } = await courseSessionContext();
    const data = await getRecapPageData(db, bookingId);
    expect(data?.course?.title).toContain("Advanced Open Water");
    expect(data?.course?.certification).toBeNull();
  });

  it("carries no course at all for an ordinary charter", async () => {
    const { db, bookingId } = await recapContext();
    expect((await getRecapPageData(db, bookingId))?.course).toBeNull();
  });

  it("prints the card this shop issued from this session", async () => {
    const { db, shop, session, bookingId, personId, instructorId } = await courseSessionContext();
    const issued = await issueShopCard(db, {
      kind: "level",
      shopId: shop.id,
      personId,
      tripId: session.id,
      issuedByPersonId: instructorId,
      level: "advanced_open_water",
    });
    expect(issued, "the seeded session could not issue its own card").not.toBeNull();

    const data = await getRecapPageData(db, bookingId);
    expect(data?.course?.certification?.level).toBe("advanced_open_water");
    expect(data?.course?.certification?.issuedAt).toBeInstanceOf(Date);
  });

  it("ignores every card that is not this session's own verified issue", async () => {
    const { db, shop, session, bookingId, personId } = await courseSessionContext();
    const other = (await upcomingTripsWithCounts(db, shop.id, new Date(0))).find(
      (trip) => trip.id !== session.id,
    );
    if (!other) throw new Error("the seeded shop has one departure");

    // 1. Self-declared: the diver's own word, never the shop's record.
    // 2. Pending: sighted but not yet confirmed.
    // 3. Imported: carried in from a spreadsheet, provenance unknown.
    // 4. Verified, this shop's — but issued from another departure.
    await insertEach(
      wholeCards([
        {
          kind: "level",
          shopId: shop.id,
          personId,
          agency: "padi",
          level: "rescue",
          selfDeclaredAt: nowDate(),
          status: "pending",
        },
        {
          kind: "level",
          shopId: shop.id,
          personId,
          agency: "padi",
          level: "rescue",
          identifier: "PENDING-1",
          status: "pending",
          issuedByShopAt: nowDate(),
          issuedFromTripId: session.id,
        },
        {
          kind: "level",
          shopId: shop.id,
          personId,
          agency: "padi",
          level: "rescue",
          identifier: "IMPORTED-1",
          status: "verified",
          importedAt: nowDate(),
        },
        {
          kind: "level",
          shopId: shop.id,
          personId,
          agency: "padi",
          level: "rescue",
          identifier: "OTHER-TRIP",
          status: "verified",
          issuedByShopAt: nowDate(),
          issuedFromTripId: other.id,
        },
      ]),
      (row) => insertCard(db, row),
    );

    expect((await getRecapPageData(db, bookingId))?.course?.certification).toBeNull();
  });

  it("prints the instructor's next step under their name, and nothing when there is none", async () => {
    const { db, shop, bookingId, instructorId } = await courseSessionContext();
    expect((await getRecapPageData(db, bookingId))?.course?.nextStep).toBeNull();

    await recordCourseNextStep(db, {
      shopId: shop.id,
      bookingId,
      instructorPersonId: instructorId,
      note: "Book your deep dive before the card arrives.",
    });
    const data = await getRecapPageData(db, bookingId);
    expect(data?.course?.nextStep?.words).toBe("Book your deep dive before the card arrives.");
    expect(data?.course?.nextStep?.byName).toBeNull();
  });
});

describe("getRecapPageState", () => {
  it("hands back the recap itself while there is one to read", async () => {
    const { db, bookingId } = await recapContext();
    const state = await getRecapPageState(db, bookingId);
    expect(state.kind).toBe("recap");
    if (state.kind !== "recap") return;
    expect(state.data.diverName).toBe("Rae Recap");
  });

  it("names nobody when the signature resolves no booking at all", async () => {
    // The one case that keeps the bare door. There is no shop to attribute the
    // link to without guessing, and a bearer token reveals only its own record.
    const { db } = await recapContext();
    expect(await getRecapPageState(db, "00000000-0000-0000-0000-000000000000")).toEqual({
      kind: "unknown",
    });
  });

  it("gives a canceled booking and a no-show the same answer, so neither is disclosed", async () => {
    const { db, bookingId } = await recapContext();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId));
    const cancelled = await getRecapPageState(db, bookingId);

    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingId));
    const noShow = await getRecapPageState(db, bookingId);

    // Same kind, so the failure state itself never says which happened — and
    // both carry the shop, which is what the diver actually came for.
    expect(cancelled.kind).toBe("dead");
    expect(noShow.kind).toBe("dead");
    if (cancelled.kind !== "dead" || noShow.kind !== "dead") return;
    expect(cancelled.shop).toEqual(noShow.shop);
    expect(cancelled.shop.name).toBeTruthy();
  });

  it("gives a called-off departure its own answer, because no fresher link will exist", async () => {
    // The blow-out shape: the trip is cancelled and every booking stays active,
    // so this diver holds a live seat on a boat that is not running. "Ask your
    // dive shop for a fresh link" is advice that cannot help them.
    const { db, reef, bookingId } = await recapContext();
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, reef.id));

    const state = await getRecapPageState(db, bookingId);
    expect(state.kind).toBe("departure-cancelled");
    if (state.kind !== "departure-cancelled") return;
    // The slug too: this is the one dead branch with a way onward, and it goes
    // to the shop's own public schedule.
    expect(state.shop.slug).toBeTruthy();
  });

  it("keeps a no-show off it too, which is the corner a negation got wrong", async () => {
    // `no_show` is not `"cancelled"`, so a branch written as "the booking was
    // not cancelled and the trip was" sent this diver to the departure card —
    // and a bearer who can see the trip left the shop's public board could
    // then read which card rendered and tell a cancelled seat from a no-show.
    // That is exactly the distinction this reader promises never to make.
    const { db, reef, bookingId } = await recapContext();
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, reef.id));
    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, bookingId));
    expect((await getRecapPageState(db, bookingId)).kind).toBe("dead");
  });

  it("keeps a diver who canceled their own seat off the departure-canceled sentence", async () => {
    // Both are true at once when a shop calls off a trip a diver had already
    // left. Their own cancellation is the fact about them, and it stays
    // collapsed with the no-show.
    const { db, reef, bookingId } = await recapContext();
    await db
      .update(tripsWithDeleted)
      .set(calledOffColumns())
      .where(eq(tripsWithDeleted.id, reef.id));
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId));
    expect((await getRecapPageState(db, bookingId)).kind).toBe("dead");
  });

  it("discloses the shop's published contact details and nothing else", async () => {
    const { db, bookingId } = await recapContext();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId));
    const state = await getRecapPageState(db, bookingId);
    if (state.kind !== "dead") throw new Error("expected the booking tier");
    // Pinned as a whole object rather than field by field: the failure this
    // guards against is a later read adding the diver's name or email to the
    // select beside the shop's, which a `toContain`-shaped assertion misses.
    expect(Object.keys(state.shop).sort()).toEqual([
      "contactEmail",
      "contactPhone",
      "defaultLocale",
      "name",
      "slug",
    ]);
  });
});

/**
 * A diver the crew marked **not boarded at departure** never left the dock
 * (`src/lib/boarding/roll-call.ts`): they turned up, so nobody marks a no-show, and the
 * boat left without them. "Here's what you dived" that evening would thank them
 * for a day they did not have. The departure result is the test,
 * read the way the manifest reads it — newest event wins, `cleared` drops out —
 * and any after-dive result that says they sailed outranks it.
 */
describe("a diver who never left the dock", () => {
  async function dockContext() {
    const ctx = await recapContext();
    const [staff] = await listStaff(ctx.db, ctx.shop.id);
    if (!staff) throw new Error("no staff");
    const party = await createBookingParty(ctx.db, [
      {
        actor: "staff",
        shopId: ctx.shop.id,
        tripId: ctx.reef.id,
        fullName: "Bo Boarded",
        email: "recap-bo@example.com",
      },
      {
        actor: "staff",
        shopId: ctx.shop.id,
        tripId: ctx.reef.id,
        fullName: "Nell Nocount",
        email: "recap-nell@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    const [boarded, noRollCall] = party.bookings.map((b) => b.bookingId);
    if (!boarded || !noRollCall) throw new Error("party bookings missing");
    let minute = 0;
    const record = (
      bookingId: string,
      status: "boarded" | "not_boarded" | "cleared",
      checkpoint: RollCallCheckpoint = "departure",
      observesPrevious = false,
    ) =>
      seedRollCallEvidence(
        ctx.db,
        {
          shopId: ctx.shop.id,
          tripId: ctx.reef.id,
          bookingId,
          recordedByPersonId: staff.person.id,
          status,
          checkpoint,
          occurredAt: new Date(ctx.reef.startsAt.getTime() + minute++ * 60 * 1000),
        },
        { observesPrevious },
      );
    // Rae (the context's own booking) is left at the dock.
    await record(boarded, "boarded");
    await record(ctx.bookingId, "not_boarded");
    return { ...ctx, ashore: ctx.bookingId, boarded, noRollCall, record };
  }

  const sendOptions = (afterTrip: Date, email: ReturnType<typeof fakeEmail>) => ({
    now: afterTrip,
    emailProvider: email.provider,
    smsProvider: fakeSms().provider,
    appOrigin: ORIGIN,
  });
  const recapsTo = (email: ReturnType<typeof fakeEmail>, bookingId: string) =>
    email.sent.filter((n) => n.kind === "trip_recap" && n.bookingId === bookingId);

  it("sends no recap to them or to a diver nobody counted, and still sends to a boarded diver", async () => {
    const { db, ashore, boarded, noRollCall, afterTrip } = await dockContext();
    const email = fakeEmail();
    await sendDueRecaps(db, sendOptions(afterTrip, email));

    expect(recapsTo(email, boarded)).toHaveLength(1);
    expect(recapsTo(email, noRollCall)).toHaveLength(0); // Never counted, so never owed
    expect(recapsTo(email, ashore)).toHaveLength(0);
    expect(await rowsFor(db, ashore)).toHaveLength(0);
  });

  it("leaves them out of a staff send for the one departure too", async () => {
    const { db, shop, reef, ashore, boarded, afterTrip } = await dockContext();
    const email = fakeEmail();
    const result = await sendTripRecaps(db, {
      shopId: shop.id,
      tripId: reef.id,
      options: sendOptions(afterTrip, email),
    });
    expect(result.ok).toBe(true);
    expect(recapsTo(email, boarded)).toHaveLength(1);
    expect(recapsTo(email, ashore)).toHaveLength(0);
  });

  it("counts the departure as sent once everyone who went has theirs", async () => {
    const { db, shop, reef, afterTrip } = await dockContext();
    expect(await hasSentTripRecap(db, shop.id, reef.id)).toBe(false);
    await sendTripRecaps(db, {
      shopId: shop.id,
      tripId: reef.id,
      options: sendOptions(afterTrip, fakeEmail()),
    });
    expect(await hasSentTripRecap(db, shop.id, reef.id)).toBe(true);
  });

  it("refuses them the recap page, so the link agrees with the email", async () => {
    const { db, ashore, boarded, noRollCall } = await dockContext();
    expect(await getRecapPageData(db, ashore)).toBeNull();
    expect(await getRecapPageState(db, ashore)).toMatchObject({ kind: "dead" });
    expect(await getRecapPageData(db, boarded)).not.toBeNull();
    expect(await getRecapPageData(db, noRollCall)).toBeNull();
  });

  it("gives the recap back after an observed departure correction", async () => {
    const { db, ashore, record, afterTrip } = await dockContext();
    await record(ashore, "cleared"); // unsaid on a counted departure: still shut
    expect(await getRecapPageData(db, ashore)).toBeNull();

    await record(ashore, "not_boarded");
    expect(await getRecapPageData(db, ashore)).toBeNull();
    await record(ashore, "boarded", "departure", true);
    expect(await getRecapPageData(db, ashore)).not.toBeNull();
    const email = fakeEmail();
    await sendDueRecaps(db, sendOptions(afterTrip, email));
    expect(recapsTo(email, ashore)).toHaveLength(1);
  });

  it("still sends to a diver left at the dock who joined the boat at a later site", async () => {
    const { db, ashore, record, afterTrip } = await dockContext();
    await record(ashore, "boarded", "after_dive_1");
    expect(await getRecapPageData(db, ashore)).not.toBeNull();
    const email = fakeEmail();
    await sendDueRecaps(db, sendOptions(afterTrip, email));
    expect(recapsTo(email, ashore)).toHaveLength(1);
  });

  it("keeps them ashore when a later checkpoint only says they were not aboard", async () => {
    const { db, shop, reef, ashore, record, afterTrip } = await dockContext();
    // A "not back aboard" after a dock `not_boarded` contradicts the dock; only
    // a `boarded` tap is evidence they sailed.
    await record(ashore, "not_boarded", "after_dive_1");
    expect(await getRecapPageData(db, ashore)).toBeNull();
    const email = fakeEmail();
    await sendDueRecaps(db, sendOptions(afterTrip, email));
    expect(recapsTo(email, ashore)).toHaveLength(0);
    const one = [{ booking: { id: ashore }, shop: { id: shop.id }, trip: { id: reef.id } }];
    expect(await bookingsLeftAtTheDock(db, one)).toEqual(new Set([ashore]));
    // The question `/ready` asks: the same answer once they joined later.
    await record(ashore, "boarded", "after_dive_1", true);
    expect(await bookingsLeftAtTheDock(db, one)).toEqual(new Set());
  });

  it("still sends to a diver who boarded at departure and sat out a later dive", async () => {
    const { db, boarded, record, afterTrip } = await dockContext();
    await record(boarded, "not_boarded", "after_dive_2");
    await record(boarded, "boarded", "after_dive_2", true);
    const email = fakeEmail();
    await sendDueRecaps(db, sendOptions(afterTrip, email));
    expect(recapsTo(email, boarded)).toHaveLength(1);
  });
});
