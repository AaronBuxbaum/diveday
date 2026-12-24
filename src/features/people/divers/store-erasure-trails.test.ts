import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { listUnfinished } from "@/db/platform/unfinished";
import {
  activityEvents,
  buddyTeamEvents,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  courses,
  interests,
  orders,
  peopleWithRemoved,
  tripsWithDeleted,
} from "@/db/schema/index";
import { ANONYMIZED_PERSON_NAME, REDACTED_TEXT } from "@/features/records/anonymization";
import { anonymizeDiver } from "@/features/records/anonymize";
import type { DeleteCustomerResult } from "@/lib/money/payments/customers";
import { ACTIVITY_REDACTED } from "@/lib/records/activity";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext, type TestShop } from "@/test/db";
import { insertInterest, insertShop } from "@/test/rows";
import { createDiver } from "./store";
import { DATE_INTEREST } from "./store.test-support";
import { erasableDiverIn, erasureNow, personIdByName } from "./store-erasure.test-support";

const ctx = fileScopedShopContext();

const erasableDiver = (override?: { db: AppDb; shop: TestShop }) =>
  erasableDiverIn(override ?? ctx);

describe("diver erasure", () => {
  /**
   * `booking_checkouts.customer_email` is un-normalized PII with no person_id,
   * and erasure cancels no booking and settles no payment — so a checkout left
   * holding the address stays a live candidate for `sendDueCheckoutRecoveries`
   * and the next cron tick mails the address the shop said it destroyed
   * (asserted end to end in src/features/money/checkout-recovery/store.test.ts).
   *
   * The column holds the *submitter's* address, so the party case has two
   * directions and both are pinned here.
   */
  describe("the checkout's copy of the address", () => {
    async function insertCheckout(
      db: AppDb,
      input: {
        shopId: string;
        tripId: string;
        sessionId: string;
        customerEmail: string;
        bookingIds: string[];
      },
    ) {
      const [row] = await db
        .insert(checkoutsOfEitherPurpose)
        .values({
          expiresAt: new Date("2099-01-01T00:00:00Z"),
          shopId: input.shopId,
          currency: "usd",
          tripId: input.tripId,
          stripeAccountId: "acct_test",
          stripeSessionId: input.sessionId,
          checkoutUrl: `https://checkout.stripe.com/c/pay/${input.sessionId}`,
          customerEmail: input.customerEmail,
          amountPerDiverCents: 18_000,
          totalCents: 18_000 * Math.max(input.bookingIds.length, 1),
        })
        .returning();
      if (!row) throw new Error("checkout insert failed");
      if (input.bookingIds.length > 0) {
        await db.insert(checkoutBookingsOfEitherPurpose).values(
          input.bookingIds.map((bookingId) => ({
            shopId: input.shopId,
            checkoutId: row.id,
            bookingId,
          })),
        );
      }
      return row;
    }

    /** Elena, plus a second diver holding their own seat on the same trip. */
    async function withCompanion() {
      const context = await erasableDiver();
      const companion = await createDiver(context.db, {
        shopId: context.shop.id,
        fullName: "Companion Cass",
        email: "cass@example.com",
      });
      if (!companion) throw new Error("companion insert failed");
      const booked = await createBooking(context.db, {
        actor: "staff",
        shopId: context.shop.id,
        tripId: context.trip.id,
        personId: companion.id,
      });
      if (!booked.ok) throw new Error(`companion booking failed: ${booked.reason}`);
      return { ...context, companion, companionBookingId: booked.bookingId };
    }

    async function emailOn(db: AppDb, checkoutId: string) {
      const [row] = await db
        .select()
        .from(checkoutsOfEitherPurpose)
        .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
      return row?.customerEmail ?? null;
    }

    it("wipes the erased diver's own address, including off a party they hold no seat on", async () => {
      const { db, shop, diver, ownerId, trip, bookingId, companionBookingId } =
        await withCompanion();

      const solo = await insertCheckout(db, {
        shopId: shop.id,
        tripId: trip.id,
        sessionId: "cs_elena_solo",
        customerEmail: "elena@example.com",
        bookingIds: [bookingId],
      });
      // Elena paid for a friend and took no seat herself: no booking of hers is
      // on this checkout at all, so a booking-join sweep cannot see it — the
      // address on it is still hers.
      const paidForAFriend = await insertCheckout(db, {
        shopId: shop.id,
        tripId: trip.id,
        sessionId: "cs_elena_for_cass",
        // Stored case-insensitively, as `startBookingCheckout` received it.
        customerEmail: "ELENA@example.com",
        bookingIds: [companionBookingId],
      });

      const result = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

      expect(await emailOn(db, solo.id)).toBeNull();
      expect(await emailOn(db, paidForAFriend.id)).toBeNull();
    });

    it("wipes an address that is no longer on the person row when the checkout is theirs alone", async () => {
      const { db, shop, diver, ownerId, trip, bookingId } = await erasableDiver();
      // Elena checked out under an older address and changed it afterwards, so
      // the address sweep cannot match it. The checkout covers nothing but her
      // own seat, so nobody else's address can be the one sitting here and
      // nobody else's payment link is lost with it.
      const stale = await insertCheckout(db, {
        shopId: shop.id,
        tripId: trip.id,
        sessionId: "cs_elena_stale",
        customerEmail: "elena-old-address@example.com",
        bookingIds: [bookingId],
      });

      const result = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

      expect(await emailOn(db, stale.id)).toBeNull();
    });

    it("leaves a party lead's own address on a checkout covering divers who were not erased", async () => {
      const { db, shop, diver, ownerId, trip, bookingId, companionBookingId } =
        await withCompanion();
      // Cass led this party and Elena was one of the seats on it. The address
      // is Cass's — a live third party who never asked to be forgotten — and
      // blanking it would destroy her contact detail and take the rest of the
      // party's payment link with it.
      const ledByCompanion = await insertCheckout(db, {
        shopId: shop.id,
        tripId: trip.id,
        sessionId: "cs_cass_party",
        customerEmail: "cass@example.com",
        bookingIds: [bookingId, companionBookingId],
      });

      const result = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

      expect(await emailOn(db, ledByCompanion.id)).toBe("cass@example.com");
    });

    it("wipes the erased diver's address off a party they led, even one covering others", async () => {
      const { db, shop, diver, ownerId, trip, bookingId, companionBookingId } =
        await withCompanion();
      // The mirror of the case above: the address is Elena's, so it goes even
      // though Cass loses the hosted link — the shop can quote her a fresh one.
      const ledByElena = await insertCheckout(db, {
        shopId: shop.id,
        tripId: trip.id,
        sessionId: "cs_elena_party",
        customerEmail: "elena@example.com",
        bookingIds: [bookingId, companionBookingId],
      });

      const result = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

      expect(await emailOn(db, ledByElena.id)).toBeNull();
    });
  });

  /**
   * The name sweep matches against every message in the shop, so its bound is
   * the whole safety property. A substring match built from a two-character
   * name (`personSchema.fullName` allows one) reaches inside `Dana`,
   * `manifest` and `changed` — and this runs inside the erasure transaction,
   * with no way back.
   */
  describe("the buddy-team trail", () => {
    /**
     * `buddy_team_events.member_names` is denormalised so it outlives the
     * membership rows a dissolve deletes, and the table is never pruned. Both
     * are deliberate, and together they made it the one place an erased diver's
     * name would stand indefinitely — still printing on the incident export's
     * timeline. Found by a security review after the trail shipped.
     */
    async function shopWithTrail(fullName: string, memberNames: string[]) {
      const { db, shop } = ctx;
      const ownerId = await personIdByName(db, shop.id, "Dana Reyes");
      const captainId = await personIdByName(db, shop.id, "Sal Moretti");
      const diver = await createDiver(db, { shopId: shop.id, fullName });
      if (!diver) throw new Error("diver insert failed");
      const [trip] = await db
        .select()
        .from(tripsWithDeleted)
        .where(eq(tripsWithDeleted.shopId, shop.id))
        .limit(1);
      if (!trip) throw new Error("no trip");
      // Scoped to this team's own `pair_id`: the demo seed writes `formed`
      // entries of its own, and the sweep is shop-wide by design.
      const pairId = crypto.randomUUID();
      await db.insert(buddyTeamEvents).values({
        shopId: shop.id,
        tripId: trip.id,
        pairId,
        action: "formed",
        memberNames,
        recordedByPersonId: captainId,
        occurredAt: erasureNow,
      });
      return { db, shop, diver, ownerId, pairId };
    }

    async function trailNamesFor(db: AppDb, pairId: string) {
      const rows = await db
        .select({ memberNames: buddyTeamEvents.memberNames })
        .from(buddyTeamEvents)
        .where(eq(buddyTeamEvents.pairId, pairId));
      return rows.map((row) => row.memberNames);
    }

    it("redacts the erased diver's name and keeps the team's size", async () => {
      const { db, shop, diver, ownerId, pairId } = await shopWithTrail("Marina Kessler", [
        "Marina Kessler",
        "Tom Okafor",
        "Lena Fischer",
      ]);
      await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      // The element is replaced, never dropped: how many people were on a team
      // is a fact about the departure, not about the person who left it.
      expect(await trailNamesFor(db, pairId)).toEqual([
        [REDACTED_TEXT, "Tom Okafor", "Lena Fischer"],
      ]);
    });

    it("leaves a trail that never named them untouched", async () => {
      const { db, shop, diver, ownerId, pairId } = await shopWithTrail("Marina Kessler", [
        "Tom Okafor",
        "Lena Fischer",
      ]);
      await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      expect(await trailNamesFor(db, pairId)).toEqual([["Tom Okafor", "Lena Fischer"]]);
    });
  });

  describe("the activity-log name match", () => {
    // The names are the only free text on the table, so the fuzzy
    // sweep matches `params` rather than a sentence. Each line here is written
    // as the names it carries; the code is the same for all of them because
    // what is under test is the *pattern*, not which sentence it lands on.
    async function shopWithHistory(fullName: string, lines: Record<string, string>[]) {
      const { db, shop } = ctx;
      const ownerId = await personIdByName(db, shop.id, "Dana Reyes");
      const captainId = await personIdByName(db, shop.id, "Sal Moretti");
      const diver = await createDiver(db, { shopId: shop.id, fullName });
      if (!diver) throw new Error("diver insert failed");
      await db.insert(activityEvents).values(
        lines.map((params) => ({
          shopId: shop.id,
          bookingId: null,
          // Attributed to staff, never to the erased diver — the actor sweep is
          // exact and would redact these for reasons that have nothing to do
          // with the name match under test.
          actorPersonId: captainId,
          code: "note_added" as const,
          params,
          occurredAt: erasureNow,
        })),
      );
      return { db, shop, diver, ownerId };
    }

    async function linesIn(db: AppDb, shopId: string) {
      const rows = await db
        .select({
          code: activityEvents.code,
          params: activityEvents.params,
        })
        .from(activityEvents)
        .where(eq(activityEvents.shopId, shopId));
      return rows;
    }

    it("does not let a two-character name redact the shop's unrelated history", async () => {
      // Every one of these names contains `al` as a substring: an unanchored
      // pattern built from a two-character name would take the lot.
      const history = [
        { actor: "Dana Reyes", diver: "Alligator Reef Charter" },
        { actor: "Sal Moretti", diver: "Calla Nyberg" },
        { actor: "Priya Sharma", diver: "Marisol Vega" },
      ];
      const { db, shop, diver, ownerId } = await shopWithHistory("Al", history);

      const result = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

      // Not one is touched.
      const after = await linesIn(db, shop.id);
      for (const params of history) expect(after).toContainEqual({ code: "note_added", params });
      expect(after.some((row) => row.code === ACTIVITY_REDACTED.code)).toBe(false);
    });

    /**
     * **The payload's own keys are not names.** `params::text` renders as
     * `{"actor": "…", "diver": "…"}` — keys included — and every key is a
     * fixed word of three or more characters sitting between non-word
     * characters, which is exactly what `\y` anchors onto. A diver who types
     * their name as `Diver` on a public booking form and then asks to be
     * forgotten would have taken the shop's entire trail with them: every
     * seating, check-in and note carries a `diver` key.
     */
    it.each(["Diver", "Actor", "Crew", "Self"])(
      "does not let a name matching a payload key (%s) redact the shop's history",
      async (name) => {
        // One row per key the payload shapes use, so each name under test has a
        // key of its own spelling somewhere in the shop's history.
        const history: Record<string, string>[] = [
          { actor: "Dana Reyes", diver: "Marisol Vega" },
          { crew: "Sal Moretti" },
          { actor: "Dana Reyes", diver: "Priya Sharma", self: "no" },
        ];
        const { db, shop, diver, ownerId } = await shopWithHistory(name, history);

        const result = await anonymizeDiver(db, {
          shopId: shop.id,
          personId: diver.id,
          actorPersonId: ownerId,
        });
        if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

        const after = await linesIn(db, shop.id);
        for (const params of history) expect(after).toContainEqual({ code: "note_added", params });
        expect(after.some((row) => row.code === ACTIVITY_REDACTED.code)).toBe(false);
      },
    );

    /**
     * **A name is compared to a value, not to its JSON rendering.** The pattern
     * is built from the stored name; `params::text` escapes a quote as `\"`
     * and a backslash as `\\`, so a name carrying either would slip past a
     * match against the serialized object. That matters because the fuzzy pass
     * is the *only* handle on a `recordTripActivity` row: those carry no
     * booking and no subject, so a seated diver's name would have stood in the
     * trail after their own erasure.
     */
    it.each(['Bea "Bee" Ochoa', "Ana\\Sofia Ruiz"])(
      "reaches a name whose spelling JSON has to escape (%s)",
      async (name) => {
        const { db, shop, diver, ownerId } = await shopWithHistory(name, [
          { actor: "Sal Moretti", diver: name },
        ]);

        const result = await anonymizeDiver(db, {
          shopId: shop.id,
          personId: diver.id,
          actorPersonId: ownerId,
        });
        if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

        const after = await linesIn(db, shop.id);
        expect(after.some((row) => Object.values(row.params).includes(name))).toBe(false);
        expect(after.some((row) => row.code === ACTIVITY_REDACTED.code)).toBe(true);
      },
    );

    it("matches a name at whole-word boundaries only", async () => {
      const untouched = { actor: "Dana Reyes", diver: "Marisol Vega" };
      const { db, shop, diver, ownerId } = await shopWithHistory("Ana", [
        untouched,
        { actor: "Sal Moretti", diver: "Ana" },
      ]);

      const result = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

      const after = await linesIn(db, shop.id);
      // The diver-scoped line (null booking_id, no person link) is reached…
      expect(after.some((row) => row.code === ACTIVITY_REDACTED.code)).toBe(true);
      expect(after.some((row) => Object.values(row.params).includes("Ana"))).toBe(false);
      // …and `Dana` is not `Ana`.
      expect(after).toContainEqual({ code: "note_added", params: untouched });
    });
  });

  /**
   * `orders.stripe_customer_id` and `stripe_invoice_id` are NOT NULL pointers
   * into the shop's own Stripe account. The customer object is *deleted* — it
   * holds no charge, invoice or dispute, so the shop's financial trail survives
   * it — and the name/email Stripe snapshots onto a finalized invoice is
   * recorded as owed, because no API reaches it
   * (ADR 20260803-processor-erasure-obligations).
   */
  describe("the diver's records at Stripe", () => {
    /** A provider that answers the same way every time and counts its calls. */
    function providerReturning(result: DeleteCustomerResult) {
      return { deleteCustomer: vi.fn().mockResolvedValue(result) };
    }

    it("deletes the Stripe customer and records the invoice snapshot as still owed", async () => {
      const { db, shop, diver, ownerId } = await erasableDiver();
      const provider = providerReturning({ status: "deleted" });

      const result = await anonymizeDiver(
        db,
        { shopId: shop.id, personId: diver.id, actorPersonId: ownerId },
        { customerProvider: provider },
      );
      expect(result).toMatchObject({
        ok: true,
        owedProcessorErasures: 1,
      });
      // Aimed at the account the order itself was created on.
      expect(provider.deleteCustomer).toHaveBeenCalledTimes(1);
      expect(provider.deleteCustomer).toHaveBeenCalledWith(
        "acct_test",
        "cus_elena",
        expect.stringContaining(":customer-delete"),
      );

      // What remains is the one thing no call can clear.
      const owed = await listUnfinished(db, shop.id, "processor_erasure");
      expect(owed).toHaveLength(1);
      expect(owed[0]).toMatchObject({
        shopId: shop.id,
        personId: diver.id,
        target: "stripe_invoice_snapshot",
        externalId: "in_elena",
        status: "owed",
        attempts: 0,
      });
      // The row is a pointer, not a person — the identity is exactly what the
      // erasure just removed.
      expect(JSON.stringify(owed[0])).not.toContain("Elena");
    });

    it("attempts the delete once per distinct customer id", async () => {
      const { db, shop, diver, ownerId } = await erasableDiver();
      // A second order for the same diver on the same Stripe customer, plus a
      // third on a different one — one delete each, not one per order.
      await db.insert(orders).values([
        {
          currency: "usd",
          shopId: shop.id,
          personId: diver.id,
          createdByPersonId: ownerId,
          status: "paid",
          paidAt: nowDate(),
          totalCents: 1000,
          stripeAccountId: "acct_test",
          stripeCustomerId: "cus_elena",
          stripeInvoiceId: "in_elena_2",
        },
        {
          currency: "usd",
          shopId: shop.id,
          personId: diver.id,
          createdByPersonId: ownerId,
          status: "paid",
          paidAt: nowDate(),
          totalCents: 2000,
          stripeAccountId: "acct_test",
          stripeCustomerId: "cus_elena_legacy",
          stripeInvoiceId: "in_elena_3",
        },
      ]);
      const provider = providerReturning({ status: "deleted" });

      await anonymizeDiver(
        db,
        { shopId: shop.id, personId: diver.id, actorPersonId: ownerId },
        { customerProvider: provider },
      );

      expect(provider.deleteCustomer.mock.calls.map((call) => call[1]).sort()).toEqual([
        "cus_elena",
        "cus_elena_legacy",
      ]);
    });

    it("does not roll back the local erasure when Stripe fails, and leaves it owed", async () => {
      const { db, shop, diver, ownerId } = await erasableDiver();
      const provider = providerReturning({ status: "failed", error: "HTTP 503" });

      const result = await anonymizeDiver(
        db,
        { shopId: shop.id, personId: diver.id, actorPersonId: ownerId },
        { customerProvider: provider },
      );
      expect(result).toMatchObject({
        ok: true,
        owedProcessorErasures: 2,
      });

      // The erasure the diver asked for stands, whatever Stripe did.
      const [person] = await db
        .select()
        .from(peopleWithRemoved)
        .where(eq(peopleWithRemoved.id, diver.id));
      expect(person).toMatchObject({ fullName: ANONYMIZED_PERSON_NAME, email: null });
      expect(person?.anonymizedAt).toBeInstanceOf(Date);

      // And the unfinished work is visible, with the reason on the row.
      const owed = await listUnfinished(db, shop.id, "processor_erasure");
      const customerRow = owed.find((row) => row.target === "stripe_customer");
      expect(customerRow).toMatchObject({ attempts: 1, lastError: "HTTP 503" });
    });

    it("attempts nothing for a diver who never had an order", async () => {
      const { db, shop, ownerId } = await erasableDiver();
      const orderless = await createDiver(db, { shopId: shop.id, fullName: "Orderless Ola" });
      if (!orderless) throw new Error("diver insert failed");
      const provider = providerReturning({ status: "deleted" });

      const result = await anonymizeDiver(
        db,
        { shopId: shop.id, personId: orderless.id, actorPersonId: ownerId },
        { customerProvider: provider },
      );
      expect(result).toMatchObject({
        ok: true,
        owedProcessorErasures: 0,
      });
      expect(provider.deleteCustomer).not.toHaveBeenCalled();
      expect(await listUnfinished(db, shop.id, "processor_erasure")).toEqual([]);
    });

    it("never deletes a bystander's Stripe customer", async () => {
      const { db, shop, diver, ownerId, trip } = await erasableDiver();
      const bystander = await createDiver(db, {
        shopId: shop.id,
        fullName: "Bystander Bea",
        email: "bea@example.com",
      });
      if (!bystander) throw new Error("bystander insert failed");
      const beaBooking = await createBooking(db, {
        actor: "staff",
        shopId: shop.id,
        tripId: trip.id,
        personId: bystander.id,
      });
      if (!beaBooking.ok) throw new Error("bystander booking failed");
      await db.insert(orders).values({
        shopId: shop.id,
        currency: "usd",
        bookingId: beaBooking.bookingId,
        personId: bystander.id,
        createdByPersonId: ownerId,
        status: "paid",
        paidAt: nowDate(),
        totalCents: 9000,
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_bea",
        stripeInvoiceId: "in_bea",
      });
      const provider = providerReturning({ status: "deleted" });

      await anonymizeDiver(
        db,
        { shopId: shop.id, personId: diver.id, actorPersonId: ownerId },
        { customerProvider: provider },
      );

      // Erasing one diver must never reach into another's records at the
      // processor — this is the irreversible one, so it is pinned hardest.
      expect(provider.deleteCustomer.mock.calls.map((call) => call[1])).toEqual(["cus_elena"]);
      const [beaOrder] = await db.select().from(orders).where(eq(orders.personId, bystander.id));
      expect(beaOrder?.stripeCustomerId).toBe("cus_bea");
    });

    it("does not raise an obligation visible to another shop", async () => {
      const { db, shop, diver, ownerId } = await erasableDiver();
      const rival = await insertShop(db, {
        name: "Rival Reef",
        slug: "rival-reef-processor-erasure",
        timezone: "UTC",
      });

      await anonymizeDiver(
        db,
        { shopId: shop.id, personId: diver.id, actorPersonId: ownerId },
        { customerProvider: providerReturning({ status: "failed", error: "HTTP 503" }) },
      );

      expect(await listUnfinished(db, shop.id, "processor_erasure")).toHaveLength(2);
      expect(await listUnfinished(db, rival.id, "processor_erasure")).toEqual([]);
    });
  });

  /**
   * A date interest is written from a public page, before any person need
   * exist, so it carries a *nullable* `person_id` snapshotted at capture when
   * the supplied address already matched a live diver. That link is the only
   * handle the sweep has once the diver changes their email.
   */
  describe("the course interest's person link", () => {
    async function inquiryFor(
      db: AppDb,
      input: { shopId: string; personId?: string; email?: string; phone?: string; name: string },
    ) {
      const [course] = await db
        .select()
        .from(courses)
        .where(eq(courses.shopId, input.shopId))
        .limit(1);
      if (!course) throw new Error("seed course missing");
      const row = await insertInterest(db, {
        shopId: input.shopId,
        ...DATE_INTEREST,
        courseId: course.id,
        personId: input.personId ?? null,
        name: input.name,
        email: input.email ?? null,
        phone: input.phone ?? null,
        experienceLevel: "certified",
        message: `${input.name} asking about the advanced course`,
      });
      return row.id;
    }

    async function inquiryById(db: AppDb, id: string) {
      const [row] = await db.select().from(interests).where(eq(interests.id, id));
      return row;
    }

    it("reaches an interest whose contact details no longer match the diver's", async () => {
      const { db, shop, diver, ownerId } = await erasableDiver();
      // The link was snapshotted when the addresses agreed; the diver has since
      // moved to a new address and dropped the number. Neither fuzzy handle can
      // find this row any more.
      const linked = await inquiryFor(db, {
        shopId: shop.id,
        personId: diver.id,
        name: "Erasure Elena",
        email: "elena-old@example.com",
      });

      const result = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: ownerId,
      });
      if (!result.ok) throw new Error("erasure refused");

      expect(await inquiryById(db, linked)).toMatchObject({
        name: null,
        email: null,
        phone: null,
        message: null,
        // Kept: it points at an already-erased row, so it discloses nothing, and
        // it is what makes a replayed erasure reach this interest again.
        personId: diver.id,
      });
    });

    it("leaves a bystander's interest standing, linked or not", async () => {
      const { db, shop, diver, ownerId } = await erasableDiver();
      const bystander = await createDiver(db, {
        shopId: shop.id,
        fullName: "Bystander Bea",
        email: "bea@example.com",
      });
      if (!bystander) throw new Error("bystander insert failed");
      const beasOwn = await inquiryFor(db, {
        shopId: shop.id,
        personId: bystander.id,
        name: "Bystander Bea",
        email: "bea@example.com",
      });
      const unlinked = await inquiryFor(db, {
        shopId: shop.id,
        name: "Walk-in Wally",
        email: "wally@example.com",
      });

      await anonymizeDiver(db, { shopId: shop.id, personId: diver.id, actorPersonId: ownerId });

      expect(await inquiryById(db, beasOwn)).toMatchObject({
        name: "Bystander Bea",
        email: "bea@example.com",
        personId: bystander.id,
      });
      expect(await inquiryById(db, unlinked)).toMatchObject({
        name: "Walk-in Wally",
        email: "wally@example.com",
        personId: null,
      });
    });
  });
});
