import { and, eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { issueBookingCapability } from "@/db/bookings/booking-capabilities";
import { createBooking } from "@/db/bookings/bookings";
import { askForDeparture } from "@/db/bookings/interests";
import { shopSenderFor } from "@/db/messages/notifications";
import {
  createShopPromoCode,
  getShopPromoByCode,
  listShopPromoCodes,
  setShopPromoEnabled,
} from "@/db/money/shop-promos";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  accountSessions,
  activityEvents,
  boats,
  bookingCapabilities,
  bookings,
  capabilities,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  interests,
  orders,
  paymentOperationIntents,
  peopleWithRemoved,
  personRoles,
  shopStripeAccounts,
  shops,
  todayReadMarkEvents,
  todayReadMarks,
  userAccounts,
} from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { getCurrentWaiverTemplate, recordWaiverTemplate } from "@/db/waivers/waivers";
import { inviteStaffMember } from "@/features/accounts/staff-accounts";
import {
  issueShoreAlertConfirmation,
  issueShoreAlertStopToken,
} from "@/features/safety/shore-alert-tokens";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { reservedTestRecipientDelivery } from "@/lib/messages/notifications/provider";
import { DEMO_MAIL_DOMAIN } from "@/lib/messages/simulator-email";
import { fileScopedShopContext, seededTestDb, unseededTestDb } from "@/test/db";
import { fakePromotions } from "@/test/fakes";
import { insertTip, tipsOf } from "@/test/tips";
import { waiverTemplateHistory } from "@/test/waiver-history";
import { createDemoShop, resetDemoSchedule, seedIfEmpty } from ".";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

describe("resetDemoSchedule", () => {
  it("resets the seeded schedule", async () => {
    const { db, shop } = ctx;
    await expect(resetDemoSchedule(db, shop.id, "lean")).resolves.toBeUndefined();
    expect((await upcomingTripsWithCounts(db, shop.id)).length).toBeGreaterThan(0);
  });

  it("restores seeded boat capacities after an over-capacity fixture changes them", async () => {
    const { db, shop } = ctx;
    await db
      .update(boats)
      .set({ capacity: 9 })
      .where(and(eq(boats.shopId, shop.id), eq(boats.name, "Mantis I")));
    await db
      .update(boats)
      .set({ capacity: 11 })
      .where(and(eq(boats.shopId, shop.id), eq(boats.name, "Mantis II")));

    await resetDemoSchedule(db, shop.id, "lean");

    const hulls = await db
      .select({ name: boats.name, capacity: boats.capacity })
      .from(boats)
      .where(eq(boats.shopId, shop.id));
    expect(Object.fromEntries(hulls.map(({ name, capacity }) => [name, capacity]))).toEqual({
      "Mantis I": 17,
      "Mantis II": 20,
    });
  });

  it("clears Today read marks so the next visit gets a fresh baseline", async () => {
    const { db, shop } = ctx;
    const [staff] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!staff) throw new Error("expected a seeded person");
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!trip) throw new Error("expected a seeded trip");
    const [mark] = await db
      .insert(todayReadMarks)
      .values({
        shopId: shop.id,
        personId: staff.id,
        dayStart: new Date("2031-05-12T00:00:00Z"),
      })
      .returning();
    const [event] = await db
      .insert(activityEvents)
      .values({
        shopId: shop.id,
        tripId: trip.id,
        code: "desk_plan_changed",
      })
      .returning();
    if (!mark || !event) throw new Error("expected Today history");
    await db
      .insert(todayReadMarkEvents)
      .values({ shopId: shop.id, markId: mark.id, eventId: event.id });

    await resetDemoSchedule(db, shop.id, "lean");

    expect(
      await db.select().from(todayReadMarks).where(eq(todayReadMarks.shopId, shop.id)),
    ).toEqual([]);
    expect(
      await db.select().from(todayReadMarkEvents).where(eq(todayReadMarkEvents.shopId, shop.id)),
    ).toEqual([]);
  });

  it("can restore the full history used by the browser demo", async () => {
    const { db, shop } = ctx;

    await resetDemoSchedule(db, shop.id, "history");

    expect(
      (await db.select().from(orders).where(eq(orders.shopId, shop.id))).length,
    ).toBeGreaterThan(0);
    expect((await tipsOf(db, shop.id)).length).toBeGreaterThan(0);
  });

  it("restores the seeded schedule after the playground is churned", async () => {
    const { db, shop } = ctx;
    const before = await upcomingTripsWithCounts(db, shop.id);

    // Simulate a prospective customer poking around: book a walk-up onto an
    // open trip, which creates a brand-new customer person.
    const open = before.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
    if (!open) throw new Error("expected open trip missing");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Walk-Up Wanda",
      email: "wanda@example.com",
    });
    expect(outcome.ok).toBe(true);

    await resetDemoSchedule(db, shop.id, "lean");

    const after = await upcomingTripsWithCounts(db, shop.id);
    expect(after.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity }))).toEqual(
      before.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity })),
    );

    // The walk-up and their booking are gone.
    const walkUp = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shop.id),
          eq(peopleWithRemoved.email, "wanda@example.com"),
        ),
      );
    expect(walkUp).toHaveLength(0);
  });

  it("clears wait-list entries so a churned playground resets cleanly", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);

    // A wait-list entry references its trip; before the reset cleared it, that
    // dangling row blocked the trips delete with an FK violation and left the
    // fixture dirty for every subsequent e2e test (the real "tests take
    // forever" cause: each poisoned reset then timed out downstream).
    const full = trips.find((t) => t.booked >= t.capacity);
    if (!full) throw new Error("expected a full trip in the seed to wait-list against");
    const outcome = await askForDeparture(db, {
      shopId: shop.id,
      tripId: full.id,
      fullName: "Wait-List Wendy",
      email: "wendy@example.com",
    });
    expect(outcome.ok).toBe(true);

    // Must not throw on the trips/people deletes, and must fully restore.
    await expect(resetDemoSchedule(db, shop.id, "lean")).resolves.toBeUndefined();

    const after = await upcomingTripsWithCounts(db, shop.id);
    expect(after.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity }))).toEqual(
      trips.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity })),
    );
    const wendy = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shop.id),
          eq(peopleWithRemoved.email, "wendy@example.com"),
        ),
      );
    expect(wendy).toHaveLength(0);
  });

  /**
   * The regression that made the e2e fleet flaky. `/api/test/reset` calls this
   * before every browser test; once Leo's self-serve unsubscribe added
   * `last_minute_list_unsubscribe_tokens` referencing the entries, the delete
   * ordering FK-violated (23503) and aborted the reset **mid-run**, leaving the
   * demo shop half-wiped. Whichever spec read it next failed on missing seeded
   * data — which is why the failure appeared to wander between `manifest`,
   * `courses`, and `gear-fit-and-age` rather than pointing at its own cause.
   */
  it("clears last-minute unsubscribe tokens instead of FK-violating on their interests", async () => {
    const { db, shop } = ctx;
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!person) throw new Error("test setup: seeded shop has no people");
    const [interest] = await db
      .insert(interests)
      .values({ shopId: shop.id, scope: "anytime", askedBy: "diver", personId: person.id })
      .returning();
    if (!interest) throw new Error("test setup: last-minute interest insert returned no row");
    await db.insert(capabilities).values({
      purpose: "interest_unsubscribe",
      shopId: shop.id,
      interestId: interest.id,
      tokenHash: `hash_${interest.id}`,
    });

    // Resolving rather than throwing is the whole assertion.
    await expect(resetDemoSchedule(db, shop.id, "lean")).resolves.toBeUndefined();

    expect(
      await db.select().from(capabilities).where(eq(capabilities.shopId, shop.id)),
    ).toHaveLength(0);
  });

  /**
   * The exact same class of regression as the last-minute unsubscribe token
   * test above, this time for the courtesy-email unsubscribe token that
   * shipped with Leo's general self-serve unsubscribe (story-backlog task
   * 122): the courtesy-email unsubscribe capability references `people`
   * directly, so it must be cleared before the people delete or this
   * FK-violates and aborts the reset mid-run.
   */
  it("clears courtesy-email unsubscribe tokens instead of FK-violating on their person", async () => {
    const { db, shop } = ctx;
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!person) throw new Error("test setup: seeded shop has no people");
    await db.insert(capabilities).values({
      purpose: "courtesy_email_unsubscribe",
      shopId: shop.id,
      personId: person.id,
      tokenHash: `hash_${person.id}`,
    });

    // Resolving rather than throwing is the whole assertion.
    await expect(resetDemoSchedule(db, shop.id, "lean")).resolves.toBeUndefined();

    expect(
      await db.select().from(capabilities).where(eq(capabilities.shopId, shop.id)),
    ).toHaveLength(0);
  });

  it("restores shop-level fixtures a test can mutate directly, not just schedule/booking data (Codex finding)", async () => {
    // e2e/visual.spec.ts sets a review link via the Settings UI and connects
    // a Stripe account via the `stripeAccount` fact, purely to render
    // those surfaces for a screenshot — neither is schedule/booking data, so
    // without this both leaked across specs in the same worker, making
    // assertions like "the review link starts absent" order-dependent.
    const { db, shop } = ctx;
    await db
      .update(shops)
      .set({
        reviewUrl: "https://g.page/r/leaked/review",
        shoreAlertEmail: "leaked@example.com",
        shoreAlertConsentAt: new Date("2026-10-15T12:00:00Z"),
        shoreAlertConsentByPersonId: shop.id,
        shoreAlertConfirmedAt: new Date("2026-10-15T12:00:00Z"),
      })
      .where(eq(shops.id, shop.id));
    await issueShoreAlertConfirmation(db, { shopId: shop.id, email: "leaked@example.com" });
    await issueShoreAlertStopToken(db, { shopId: shop.id, email: "leaked@example.com" });
    const account = await upsertShopStripeAccount(db, shop.id, "acct_leaked_test");
    await setShopStripeAccountStatus(db, account.stripeAccountId, {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });

    await resetDemoSchedule(db, shop.id, "lean");

    const [resetShop] = await db.select().from(shops).where(eq(shops.id, shop.id));
    expect(resetShop?.reviewUrl).toBeNull();
    // H-20261014-stale-roll-call-recipients: a spec's shore contact address leaves with the reset, links and all.
    expect(resetShop).toMatchObject({
      shoreAlertEmail: null,
      shoreAlertConsentAt: null,
      shoreAlertConsentByPersonId: null,
      shoreAlertConfirmedAt: null,
    });
    expect(
      await db.select().from(capabilities).where(eq(capabilities.shopId, shop.id)),
    ).toHaveLength(0);
    const [stripeRow] = await db
      .select()
      .from(shopStripeAccounts)
      .where(eq(shopStripeAccounts.shopId, shop.id));
    expect(stripeRow).toBeUndefined();
  });

  it("puts a boat's certificate and paper dates back to never recorded, so a lapsed insurance date from one capture never stands on the next manifest", async () => {
    const { db, shop } = ctx;
    await db
      .update(boats)
      .set({
        certifiedPassengers: 6,
        inspectionDueOn: "2026-01-01",
        registrationExpiresOn: "2026-01-01",
        insuranceExpiresOn: "2026-01-01",
      })
      .where(eq(boats.shopId, shop.id));

    await resetDemoSchedule(db, shop.id, "lean");

    const fleet = await db.select().from(boats).where(eq(boats.shopId, shop.id));
    expect(fleet.length).toBeGreaterThan(0);
    for (const boat of fleet) {
      expect(boat).toMatchObject({
        certifiedPassengers: null,
        inspectionDueOn: null,
        registrationExpiresOn: null,
        insuranceExpiresOn: null,
      });
    }
  });

  it("restores the waiver to its seeded version history with the shop's own title, so an edited release text doesn't leak into the next spec", async () => {
    // Editing the release text appends a version rather than mutating the one
    // divers may already have signed, so the edit survives a reset that only
    // clears signed records — leaving the next spec a version ahead and reading
    // the previous test's body (e2e/waivers.spec.ts's own version check).
    //
    // "Seeded state" is a *history*, not one row: the demo shop ships with two
    // superseded wordings behind its live release
    // (src/db/seed/waiver-versions.ts), and a reset that restored a bare
    // version 1 would silently empty the template history the demo exists to
    // show.
    const { db, shop } = ctx;
    const before = await getCurrentWaiverTemplate(db, shop.id);
    const seededHistory = await waiverTemplateHistory(db, shop.id);
    expect(before?.version).toBe(seededHistory.length);
    expect(seededHistory.length).toBeGreaterThan(1);

    const edited = await recordWaiverTemplate(db, {
      shopId: shop.id,
      title: before?.title ?? "",
      body: "Leaked release text from a previous spec.",
    });
    expect(edited.template.version).toBe(seededHistory.length + 1);

    await resetDemoSchedule(db, shop.id, "lean");

    const after = await getCurrentWaiverTemplate(db, shop.id);
    expect(after?.version).toBe(seededHistory.length);
    expect(after?.title).toBe(before?.title);
    expect(after?.body).toBe(before?.body);
    expect(await waiverTemplateHistory(db, shop.id)).toHaveLength(seededHistory.length);
  });

  it("restores the seeded promo and its completed redemption, so a spec cannot leak promo state (#330)", async () => {
    // Codes were exempted from this reset for a long time as "shop config".
    // But `setShopPromoEnabled` is a one-click staff action, so a spec that
    // switches REEF10 off leaves the next spec in the same worker with a
    // diver-facing promo box that refuses the very code the seed promises —
    // and a code some test minted outlives the test that minted it.
    const { db, shop } = ctx;
    const seeded = await getShopPromoByCode(db, shop.id, "REEF10");
    if (!seeded) throw new Error("seeded REEF10 promo code missing");
    expect(seeded.status).toBe("active");
    expect(
      (await listShopPromoCodes(db, shop.id)).promos.find((promo) => promo.code === "REEF10")
        ?.timesRedeemed,
    ).toBe(1);

    expect(await setShopPromoEnabled(db, shop.id, seeded.id, false)).toBe(true);
    expect((await getShopPromoByCode(db, shop.id, "REEF10"))?.status).toBe("disabled");

    // Minting a code needs a connected account (the real staff path mints the
    // Stripe objects behind it), so connect one — which this reset clears too.
    const account = await upsertShopStripeAccount(db, shop.id, "acct_promo_reset_test");
    await setShopStripeAccountStatus(db, account.stripeAccountId, {
      chargesEnabled: true,
      payoutsEnabled: true,
      detailsSubmitted: true,
    });
    const minted = await createShopPromoCode(
      db,
      {
        shopId: shop.id,
        code: "LEAKED20",
        description: "Minted by a previous spec",
        discountPercent: 20,
        scope: "all",
      },
      fakePromotions(),
    );
    expect(minted.ok).toBe(true);

    await resetDemoSchedule(db, shop.id, "lean");

    const after = await getShopPromoByCode(db, shop.id, "REEF10");
    expect(after?.status).toBe("active");
    expect(after?.discountPercent).toBe(seeded.discountPercent);
    expect(after?.scope).toBe(seeded.scope);
    expect(after?.description).toBe(seeded.description);
    expect(
      (await listShopPromoCodes(db, shop.id)).promos.find((promo) => promo.code === "REEF10")
        ?.timesRedeemed,
    ).toBe(1);
    // The other seeded code comes back too, and the test-minted one does not.
    expect(await getShopPromoByCode(db, shop.id, "OPENWATER25")).not.toBeNull();
    expect(await getShopPromoByCode(db, shop.id, "LEAKED20")).toBeNull();
  });

  it("purges a staff member invited mid-test, not just non-staff churn (was the flakiest screenshot in the visual suite: settings/team leaking a test-invited instructor)", async () => {
    const { db, shop } = ctx;
    const before = await listStaff(db, shop.id);

    const invite = await inviteStaffMember(db, {
      shopId: shop.id,
      fullName: "Priya Nair",
      // A unique suffix, not a time read — the clock is frozen, so two of
      // these in one worker would collide on the email uniqueness constraint.
      email: `new-instructor-${crypto.randomUUID()}@example.com`,
      roles: ["instructor"],
    });
    expect(invite.ok).toBe(true);

    await resetDemoSchedule(db, shop.id, "lean");

    const after = await listStaff(db, shop.id);
    expect(after.map((s) => s.person.fullName).sort()).toEqual(
      before.map((s) => s.person.fullName).sort(),
    );
    const leaked = await db
      .select()
      .from(peopleWithRemoved)
      .where(
        and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Priya Nair")),
      );
    expect(leaked).toHaveLength(0);
  });

  it("deletes a booking's tip instead of FK-violating on the booking it references (Codex finding — resetDemoSchedule has its own child-first list, separate from deleteDemoShopCascade's)", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
    if (!open) throw new Error("expected open trip missing");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Tip Tessa",
      email: "tessa@example.com",
    });
    if (!outcome.ok) throw new Error("setup booking failed");
    await insertTip(db, {
      shopId: shop.id,
      currency: "usd",
      bookingId: outcome.bookingId,
      stripeAccountId: "acct_demo",
      stripeSessionId: `cs_demo_${outcome.bookingId}`,
      amountCents: 1000,
    });

    // No FK violation here is the real assertion — tips must go before bookings.
    await expect(resetDemoSchedule(db, shop.id, "lean")).resolves.toBeUndefined();
    expect((await tipsOf(db, shop.id)).length).toBe(0);
  });

  it("clears issued booking capabilities so a churned playground resets cleanly", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
    if (!open) throw new Error("expected open trip missing");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Capability Cameron",
      email: "cameron@example.com",
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("expected booking to succeed");
    // A readiness/confirm capability row references the booking; before the
    // reset cleared it, that row blocked the bookings delete with an FK
    // violation (23503) and left every subsequent test's fixture dirty.
    const issued = await issueBookingCapability(db, {
      shopId: shop.id,
      bookingId: outcome.bookingId,
      purpose: "readiness",
    });
    expect(issued).not.toBeNull();

    await expect(resetDemoSchedule(db, shop.id, "lean")).resolves.toBeUndefined();

    const after = await upcomingTripsWithCounts(db, shop.id);
    expect(after.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity }))).toEqual(
      trips.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity })),
    );
    const remainingCapabilities = await db
      .select()
      .from(bookingCapabilities)
      .where(eq(bookingCapabilities.shopId, shop.id));
    expect(remainingCapabilities).toHaveLength(0);
  });

  it("clears checkout and payment-intent rows so a churned playground resets cleanly", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
    if (!open) throw new Error("expected open trip missing");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Checkout Chris",
      email: "chris@example.com",
    });
    if (!outcome.ok) throw new Error("expected booking to succeed");

    // A Stripe checkout and its payment-operation intent reference the booking,
    // trip, and order. Before the reset cleared them, those rows blocked the
    // bookings/trips deletes with an FK violation (23503) and left every
    // subsequent e2e test's fixture dirty — the pre-existing gap that made
    // trips.spec flake once a payment test (refunds/checkout) ran ahead of it in
    // the same worker.
    const [checkout] = await db
      .insert(checkoutsOfEitherPurpose)
      .values({
        expiresAt: new Date("2099-01-01T00:00:00Z"),
        shopId: shop.id,
        currency: "usd",
        tripId: open.id,
        stripeAccountId: "acct_test",
        stripeSessionId: `cs_test_${outcome.bookingId}`,
        amountPerDiverCents: 12000,
        totalCents: 12000,
      })
      .returning();
    if (!checkout) throw new Error("checkout insert failed");
    await db
      .insert(checkoutBookingsOfEitherPurpose)
      .values({ shopId: shop.id, checkoutId: checkout.id, bookingId: outcome.bookingId });
    await db.insert(paymentOperationIntents).values({
      shopId: shop.id,
      kind: "checkout_session",
      tripId: open.id,
      bookingId: outcome.bookingId,
    });

    await expect(resetDemoSchedule(db, shop.id, "lean")).resolves.toBeUndefined();

    const after = await upcomingTripsWithCounts(db, shop.id);
    expect(after.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity }))).toEqual(
      trips.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity })),
    );
    expect(
      await db
        .select()
        .from(checkoutsOfEitherPurpose)
        .where(eq(checkoutsOfEitherPurpose.stripeSessionId, `cs_test_${outcome.bookingId}`)),
    ).toHaveLength(0);
    expect(
      await db
        .select()
        .from(paymentOperationIntents)
        .where(eq(paymentOperationIntents.shopId, shop.id)),
    ).toHaveLength(0);
  });

  it("clears non-staff logins so a churned playground resets cleanly", async () => {
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const open = trips.find((t) => t.title === "Two-Tank Reef — Christ of the Abyss");
    if (!open) throw new Error("expected open trip missing");
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: open.id,
      fullName: "Login Logan",
      email: "logan@example.com",
    });
    if (!outcome.ok) throw new Error("expected booking to succeed");

    // A non-staff diver can carry a login (user_accounts.person_id) — contact
    // import (src/features/records/import/store.ts) and diver signup both mint one. Before the reset
    // cleared it, that login blocked the delete of its owner with an FK
    // violation (23503) and aborted the whole reset, leaking the churned
    // schedule into every later e2e spec's fixture.
    const [logan] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(
        and(
          eq(peopleWithRemoved.shopId, shop.id),
          eq(peopleWithRemoved.email, "logan@example.com"),
        ),
      );
    if (!logan) throw new Error("expected booked diver row");
    const [loganAccount] = await db
      .insert(userAccounts)
      .values({
        personId: logan.id,
        email: "logan@example.com",
        hashedPassword: "x",
        status: "active",
      })
      .returning({ id: userAccounts.id });
    if (!loganAccount) throw new Error("expected diver account row");
    await db.insert(accountSessions).values({
      userAccountId: loganAccount.id,
      personId: logan.id,
      shopId: shop.id,
      shopSlug: shop.slug,
      roles: [],
      name: "Login Logan",
      token: "logan-session",
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
    });

    await expect(resetDemoSchedule(db, shop.id, "lean")).resolves.toBeUndefined();

    const after = await upcomingTripsWithCounts(db, shop.id);
    expect(after.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity }))).toEqual(
      trips.map((t) => ({ title: t.title, booked: t.booked, capacity: t.capacity })),
    );
    // The diver and their orphaned login are both gone.
    expect(
      await db
        .select()
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.email, "logan@example.com")),
    ).toHaveLength(0);
    expect(
      await db.select().from(userAccounts).where(eq(userAccounts.email, "logan@example.com")),
    ).toHaveLength(0);
    expect(
      await db.select().from(accountSessions).where(eq(accountSessions.personId, logan.id)),
    ).toHaveLength(0);
  });

  it("keeps staff and their logins intact so the demo session survives", async () => {
    const { db, shop } = ctx;
    const staffBefore = await listStaff(db, shop.id);
    const accountsBefore = await db.select().from(userAccounts);

    await resetDemoSchedule(db, shop.id, "lean");

    const staffAfter = await listStaff(db, shop.id);
    const accountsAfter = await db.select().from(userAccounts);
    expect(staffAfter.map((s) => s.person.id).sort()).toEqual(
      staffBefore.map((s) => s.person.id).sort(),
    );
    expect(accountsAfter.map((a) => a.id).sort()).toEqual(accountsBefore.map((a) => a.id).sort());
  });

  it("leaves no orphaned bookings, customers, or roles after reset", async () => {
    const { db, shop } = ctx;
    await resetDemoSchedule(db, shop.id, "lean");

    // Every remaining booking points at a live trip and person (no dangling rows).
    const roster = await db
      .select({ bookingId: bookings.id })
      .from(bookings)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
      .where(eq(bookings.shopId, shop.id));
    const allBookings = await db.select().from(bookings).where(eq(bookings.shopId, shop.id));
    expect(roster).toHaveLength(allBookings.length);

    // No role row survives without its person.
    const roles = await db.select({ personId: personRoles.personId }).from(personRoles);
    const orphanedRoles = await db
      .select({ personId: personRoles.personId })
      .from(personRoles)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, personRoles.personId));
    expect(orphanedRoles).toHaveLength(roles.length);
  });
});

describe("seedIfEmpty (CR-010)", () => {
  it("seeds a fresh database and is a no-op the second time", async () => {
    const db = await unseededTestDb();
    await expect(db.select({ id: shops.id }).from(shops)).resolves.toHaveLength(0);

    await seedIfEmpty(db);
    const seeded = await db.select({ id: shops.id }).from(shops);
    expect(seeded.length).toBeGreaterThan(0);

    // A shop already exists, so a second call must not mint a duplicate demo
    // shop (or throw on the unique slug it would collide with).
    await seedIfEmpty(db);
    await expect(db.select({ id: shops.id }).from(shops)).resolves.toHaveLength(seeded.length);
  });

  it("rolls back the whole seed atomically when the enclosing transaction fails", async () => {
    // src/db/client.ts's init() wraps seedIfEmpty in exactly this shape — a
    // transaction that seedIfEmpty runs inside of, so a failure after it
    // completes (a crash writing the return value, a network blip) undoes
    // every row instead of leaving a half-seeded shop a retry would find
    // already non-empty and stop repairing (CR-010).
    const db = await unseededTestDb();
    await expect(
      db.transaction(async (tx) => {
        await seedIfEmpty(tx);
        // seeding itself succeeded; simulate a failure elsewhere in the
        // same attempt before the transaction gets to commit.
        throw new Error("simulated failure after seeding");
      }),
    ).rejects.toThrow("simulated failure after seeding");

    // Nothing survived the rollback — a retry sees a genuinely empty
    // database, not a shop with no staff/trips/courses.
    await expect(db.select({ id: shops.id }).from(shops)).resolves.toHaveLength(0);

    // The retry itself then succeeds cleanly.
    await seedIfEmpty(db);
    await expect(db.select({ id: shops.id }).from(shops)).resolves.not.toHaveLength(0);
  });
});

describe("seeded addresses", () => {
  it("read like a person's to staff, and deliver to the SES mailbox simulator, never to a domain the provider refuses", async () => {
    const { db, shop } = ctx;
    await resetDemoSchedule(db, shop.id, "history");

    const staffIds = new Set(
      (
        await db
          .select({ personId: personRoles.personId })
          .from(personRoles)
          .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, personRoles.personId))
          .where(
            and(eq(peopleWithRemoved.shopId, shop.id), inArray(personRoles.role, [...STAFF_ROLES])),
          )
      ).map((row) => row.personId),
    );
    const divers = (
      await db.select().from(peopleWithRemoved).where(eq(peopleWithRemoved.shopId, shop.id))
    ).flatMap(({ id, email }) => (email && !staffIds.has(id) ? [email] : []));
    expect(staffIds.size).toBeGreaterThan(0);
    expect(divers.length).toBeGreaterThan(20);
    const shopDesks = (await db.select({ email: shops.contactEmail }).from(shops))
      .map((row) => row.email)
      .filter((email): email is string => Boolean(email));

    for (const email of [...divers, ...shopDesks]) {
      // What staff read; never deliverable.
      expect(email.endsWith(`@${DEMO_MAIL_DOMAIN}`), email).toBe(true);
      expect(reservedTestRecipientDelivery(email), email).not.toBeNull();
    }
    // The demo shop's sends say so, and the provider holds them (`NotificationSender.demoShop`).
    expect((await shopSenderFor(db, shop.id))?.demoShop).toBe(true);
    // Unique per diver, which the simulator's `+label` then carries.
    expect(new Set(divers).size).toBe(divers.length);
  });
});

describe("a demo shop mint that meets a taken slug inside a transaction", () => {
  it("retries on a usable transaction and says it ran out of names", async () => {
    const db = await seededTestDb();
    await expect(
      db.transaction((tx) => createDemoShop(tx, { slug: "blue-mantis" })),
    ).rejects.toThrow("no free demo shop name");
  });
});
