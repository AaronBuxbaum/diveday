import { and, eq, gte, inArray, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { recordRollCall } from "@/db/boarding/manifests";
import {
  authProviderAccounts,
  authVerifications,
  bookings,
  formDrafts,
  integrationEvents,
  interests,
  orders,
  peopleWithRemoved,
  personRoles,
  recapPulses,
  rollCallEventsBothSubjects,
  shops,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema/index";
import { enqueueOrderIntegrationEvent } from "@/db/shop-setup/integration-events";
import { recordShopIntegration } from "@/features/shop-setup/integrations/store";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { fileScopedShopContext } from "@/test/db";
import { demoteOwnerToManager } from "@/test/staff-session";
import { anonymizeDiver } from "./anonymize";

const fileCtx = fileScopedShopContext({ history: true });

async function erasureFixtures() {
  const { db, shop } = fileCtx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  if (!owner) throw new Error("expected the seeded owner");
  return { db, shop, owner };
}

describe("anonymizeDiver — the roll-call note (ADR 20260828-a-missing-diver-gets-a-sentence)", () => {
  /** The boarding fact survives an erasure as a safety record; the crew's free-text note about the person does not. */
  it("clears what a crew member wrote about a diver who is erased", async () => {
    const { db, shop, owner } = await erasureFixtures();
    // A booking `recordRollCall` will actually accept, picked deterministically.
    const [booking] = await db
      .select({ id: bookings.id, tripId: bookings.tripId, personId: bookings.personId })
      .from(bookings)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, shop.id),
          ne(bookings.status, "cancelled"),
          eq(tripsWithDeleted.status, "scheduled"),
          gte(tripsWithDeleted.plannedDives, 1),
        ),
      )
      .orderBy(bookings.id)
      .limit(1);
    if (!booking) throw new Error("expected a seeded booking on a scheduled dive trip");
    const recorded = await recordRollCall(db, {
      shopId: shop.id,
      tripId: booking.tripId,
      bookingId: booking.id,
      recordedByPersonId: owner.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
      note: "Surfaced 200 m north, picked up by Reef Runner at 14:31.",
    });
    expect(recorded).toMatchObject({ ok: true });

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: booking.personId,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const notes = await db
      .select({ note: rollCallEventsBothSubjects.note })
      .from(rollCallEventsBothSubjects)
      .where(
        and(
          eq(rollCallEventsBothSubjects.shopId, shop.id),
          eq(rollCallEventsBothSubjects.bookingId, booking.id),
        ),
      );
    expect(notes.length).toBeGreaterThan(0);
    // The boarding fact stays — that is the safety record. The sentence goes.
    expect(notes.every((row) => row.note === null)).toBe(true);
  });
});

describe("anonymizeDiver — the private word (ADR 20260904-reef-all-the-way-down, D40)", () => {
  /**
   * A recap pulse is free text a diver typed about their day, shown on Reviews and exported.
   * A withdrawn pulse (`deleted_at`) still holds the words, so it is scrubbed too.
   */
  it("takes the words and leaves the shop's record that it heard something", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const seats = await db
      .select({ id: bookings.id, tripId: bookings.tripId, personId: bookings.personId })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), ne(bookings.status, "cancelled")))
      .orderBy(bookings.id)
      .limit(2);
    const [live, withdrawn] = seats;
    if (!live || !withdrawn) throw new Error("expected two seeded bookings");
    await db.delete(recapPulses).where(inArray(recapPulses.bookingId, [live.id, withdrawn.id]));
    await db.insert(recapPulses).values([
      {
        shopId: shop.id,
        bookingId: live.id,
        tripId: live.tripId,
        personId: live.personId,
        categories: ["gear"],
        note: "The regulator I was handed free-flowed on the second dive.",
      },
      {
        shopId: shop.id,
        bookingId: withdrawn.id,
        tripId: withdrawn.tripId,
        personId: withdrawn.personId,
        categories: ["boat"],
        note: "Taken back, but the words were on file until now.",
        deletedAt: new Date("2026-08-25T00:00:00.000Z"),
      },
    ]);

    for (const seat of [live, withdrawn]) {
      const erased = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: seat.personId,
        actorPersonId: owner.id,
      });
      expect(erased.ok).toBe(true);
    }

    const rows = await db
      .select({ id: recapPulses.id, note: recapPulses.note, categories: recapPulses.categories })
      .from(recapPulses)
      .where(inArray(recapPulses.bookingId, [live.id, withdrawn.id]));
    expect(rows.length).toBe(2);
    // The words are the diver's and go.
    expect(rows.every((row) => row.note === null)).toBe(true);
    // The row stays: that a shop received and settled a piece of feedback is
    // its own operational record, the same call the review scrub above makes.
    expect(rows.every((row) => row.categories.length > 0)).toBe(true);
  });
});

describe("anonymizeDiver — the welcome consent (issue #1182)", () => {
  /**
   * `bookings.welcome_shared_at` is consent, not a boarding fact; a stamp left behind would keep
   * the manifest introducing a person who asked to be forgotten.
   */
  it("takes back the permission a diver gave the crew", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [booking] = await db
      .select({ id: bookings.id, personId: bookings.personId })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), ne(bookings.status, "cancelled")))
      .orderBy(bookings.id)
      .limit(1);
    if (!booking) throw new Error("expected a seeded booking");
    await db
      .update(bookings)
      .set({
        welcomeSharedAt: new Date("2026-07-20T12:00:00Z"),
        // "Running late" (J3) is the diver's own statement too.
        runningLateAt: new Date("2026-07-20T12:30:00Z"),
        // So is the booker's "Under 18" on the seat (H-20261013-under-18-on-party).
        minorDeclaredAt: new Date("2026-07-20T12:45:00Z"),
      })
      .where(eq(bookings.id, booking.id));

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: booking.personId,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const [after] = await db
      .select({
        welcomeSharedAt: bookings.welcomeSharedAt,
        runningLateAt: bookings.runningLateAt,
        minorDeclaredAt: bookings.minorDeclaredAt,
      })
      .from(bookings)
      .where(eq(bookings.id, booking.id));
    expect(after?.welcomeSharedAt).toBeNull();
    expect(after?.runningLateAt).toBeNull();
    expect(after?.minorDeclaredAt).toBeNull();
  });

  /** `bookings.last_dived_band` is the diver's own answer about themselves, like the cleared `dive_intent`. */
  it("takes the diver's recency answer with them", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [booking] = await db
      .select({ id: bookings.id, personId: bookings.personId })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), ne(bookings.status, "cancelled")))
      .orderBy(bookings.id)
      .limit(1);
    if (!booking) throw new Error("expected a seeded booking");
    await db
      .update(bookings)
      .set({ lastDivedBand: "over_five_years" })
      .where(eq(bookings.id, booking.id));

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: booking.personId,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const [after] = await db
      .select({ lastDivedBand: bookings.lastDivedBand })
      .from(bookings)
      .where(eq(bookings.id, booking.id));
    expect(after?.lastDivedBand).toBeNull();
  });

  // H-20260724-one-person-per-email: a held seat keeps the name it was booked under so staff can see who
  // the guess was between. It is a person's name, so it goes with the erasure.
  it("takes the name a held seat was booked under with them", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [booking] = await db
      .select({ id: bookings.id, personId: bookings.personId })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), ne(bookings.status, "cancelled")))
      .orderBy(bookings.id)
      .limit(1);
    if (!booking) throw new Error("expected a seeded booking");
    await db
      .update(bookings)
      .set({
        identityUnconfirmedAt: new Date("2026-07-20T12:00:00Z"),
        identityBookedAs: "Hana Park",
      })
      .where(eq(bookings.id, booking.id));

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: booking.personId,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const [after] = await db
      .select({ identityBookedAs: bookings.identityBookedAs })
      .from(bookings)
      .where(eq(bookings.id, booking.id));
    expect(after?.identityBookedAs).toBeNull();
  });
});

describe("anonymizeDiver — the integration outbox (issue #1016)", () => {
  /**
   * `integration_events.payload` carries no `person_id`, so a name in it could not be scrubbed:
   * the payload names the customer by id and delivery resolves the rest.
   */
  it("leaves no name or email in an order event's payload", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await recordShopIntegration(db, {
      shopId: shop.id,
      provider: "zapier",
      credentials: { webhookUrl: "https://hooks.zapier.com/hooks/catch/123456/abcdef" },
      settings: { eventTypes: ["order.paid"] },
    });

    const staffIds = await db
      .select({ id: personRoles.personId })
      .from(personRoles)
      .where(inArray(personRoles.role, [...STAFF_ROLES]));
    const staff = new Set(staffIds.map((row) => row.id));
    const orderRows = await db
      .select({ id: orders.id, personId: orders.personId })
      .from(orders)
      .where(eq(orders.shopId, shop.id));
    const order = orderRows.find((row) => row.personId && !staff.has(row.personId));
    if (!order?.personId) throw new Error("expected a seeded order belonging to a diver");
    const [diver] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, order.personId))
      .limit(1);
    if (!diver) throw new Error("expected the order's diver");

    await enqueueOrderIntegrationEvent(db, {
      shopId: shop.id,
      orderId: order.id,
      eventType: "order.paid",
      idempotencyKey: `order:${order.id}:paid`,
    });

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const events = await db
      .select()
      .from(integrationEvents)
      .where(eq(integrationEvents.shopId, shop.id));
    expect(events.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(events.map((event) => event.payload));
    expect(serialized).not.toContain(diver.fullName);
    if (diver.email) expect(serialized).not.toContain(diver.email);
    if (diver.phone) expect(serialized).not.toContain(diver.phone);
  });
});
describe("anonymizeDiver — a provider login (issue #1594)", () => {
  /**
   * `auth_provider_accounts` (better-auth's `account`) holds credential material. No OAuth provider
   * writes a row yet, so one is inserted by hand to hold the erasure promise for when one does.
   */
  it("destroys the tokens a provider sign-in would have left behind", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({
        shopId: shop.id,
        fullName: "Rafaela Costa",
        email: "rafaela@example.com",
      })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    const [account] = await db
      .insert(userAccounts)
      .values({
        personId: diver.id,
        email: "rafaela@example.com",
        hashedPassword: "argon2-of-something",
        status: "active",
      })
      .returning({ id: userAccounts.id });
    if (!account) throw new Error("fixture insert failed");
    await db.insert(authProviderAccounts).values({
      userAccountId: account.id,
      providerId: "google",
      accountId: "google-subject-1",
      accessToken: "live-access-token",
      refreshToken: "live-refresh-token",
      idToken: "live-id-token",
      password: "a-credentials-hash",
      scope: "openid email",
    });
    // better-auth's `verification`: `identifier` is the address and `value` a live bearer token.
    await db.insert(authVerifications).values([
      {
        identifier: "rafaela@example.com",
        value: "a-live-reset-token",
        expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      },
      {
        identifier: account.id,
        value: "a-live-verification-token",
        expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      },
    ]);

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    expect(
      await db
        .select()
        .from(authProviderAccounts)
        .where(eq(authProviderAccounts.userAccountId, account.id)),
    ).toEqual([]);
    expect(await db.select().from(authVerifications)).toEqual([]);
  });
});

/**
 * The erasure is one transaction, so a refusing foreign key undoes all of it. This is a state
 * assertion; `erasure-coverage.test.ts` holds the foreign-key class. It asserts on
 * `people.anonymized_at`, which a rolled-back scrub never stamps.
 */
describe("anonymizeDiver — a wait-listed diver who was also invited (issue #1616)", () => {
  it("erases through, rather than rolling the whole transaction back", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Lucia Ferreira", email: "lucia@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });

    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id))
      .orderBy(tripsWithDeleted.id)
      .limit(1);
    if (!trip) throw new Error("expected a seeded departure");

    await db.insert(interests).values([
      {
        shopId: shop.id,
        scope: "departure",
        askedBy: "diver",
        tripId: trip.id,
        personId: diver.id,
        partySize: 1,
      },
      { shopId: shop.id, scope: "anytime", askedBy: "diver", personId: diver.id },
    ]);

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, diver.id));
    expect(row?.anonymizedAt).not.toBeNull();
    expect(row?.email).toBeNull();
    expect(await db.select().from(interests).where(eq(interests.personId, diver.id))).toEqual([]);
  });
});

/**
 * `form_drafts.person_id` is the staffer who typed, not the diver typed about, so a `new_diver`
 * draft holding this diver's name and contacts is found by its contents.
 */
describe("anonymizeDiver — an unfinished form about the erased diver (issue #1620)", () => {
  it("drops the draft that names them and leaves the one that does not", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Tomás Herrera", email: "tomas@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });

    // Both drafts are the owner's; one is about the erased diver, the other about a stranger.
    await db.insert(formDrafts).values([
      {
        shopId: shop.id,
        personId: owner.id,
        form: "new_diver",
        fields: {
          fullName: "Tomás Herrera",
          email: "tomas@example.com",
          phone: "+34 600 555 019",
          emergencyContactName: "Pilar Herrera",
        },
      },
      {
        shopId: shop.id,
        personId: owner.id,
        form: "took_a_call",
        fields: { fullName: "Someone Else", email: "someone.else@example.com" },
      },
    ]);

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const left = await db.select().from(formDrafts).where(eq(formDrafts.shopId, shop.id));
    expect(left).toHaveLength(1);
    expect(left[0]?.form).toBe("took_a_call");
    // Nothing of the erased diver survives in what is left, including the
    // emergency contact — a third party's details that only this draft held.
    expect(JSON.stringify(left)).not.toContain("Tomás Herrera");
    expect(JSON.stringify(left)).not.toContain("tomas@example.com");
    expect(JSON.stringify(left)).not.toContain("Pilar Herrera");
  });
});

/** `people.email` is nullable, and `erasure-coverage.test.ts` sees a `delete` but not an `if` above it. */
describe("anonymizeDiver — a draft about a diver with no address (issue #1620)", () => {
  it("reaches it by phone, and by name when there is no phone either", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [byPhone] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Ingrid Solberg", phone: "+47 900 55 019" })
      .returning({ id: peopleWithRemoved.id });
    const [byName] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Kwabena Osei-Bonsu" })
      .returning({ id: peopleWithRemoved.id });
    if (!byPhone || !byName) throw new Error("fixture insert failed");
    await db.insert(personRoles).values([
      { personId: byPhone.id, role: "diver" },
      { personId: byName.id, role: "diver" },
    ]);
    expect(
      (await db.select().from(peopleWithRemoved).where(eq(peopleWithRemoved.id, byPhone.id)))[0]
        ?.email,
    ).toBeNull();

    await db.insert(formDrafts).values([
      {
        shopId: shop.id,
        personId: owner.id,
        form: "new_diver",
        fields: { fullName: "Ingrid Solberg", phone: "+47 900 55 019" },
      },
      {
        shopId: shop.id,
        personId: owner.id,
        form: "took_a_call",
        fields: { fullName: "Kwabena Osei-Bonsu", reply: "call back after the weekend" },
      },
    ]);

    for (const person of [byPhone, byName]) {
      const erased = await anonymizeDiver(db, {
        shopId: shop.id,
        personId: person.id,
        actorPersonId: owner.id,
      });
      expect(erased.ok).toBe(true);
    }

    expect(await db.select().from(formDrafts).where(eq(formDrafts.shopId, shop.id))).toEqual([]);
  });
});

/** The same address legitimately exists in two shops, so each sweep must carry `shop_id`. */
describe("anonymizeDiver — the address sweeps stop at the shop boundary", () => {
  it("leaves another shop's draft and recipient row alone", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const shared = "nadia@example.com";
    const [other] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-boundary", timezone: "UTC" })
      .returning({ id: shops.id });
    if (!other) throw new Error("fixture insert failed");
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Nadia Haddad", email: shared })
      .returning({ id: peopleWithRemoved.id });
    const [elsewhere] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: other.id, fullName: "Nadia Haddad", email: shared })
      .returning({ id: peopleWithRemoved.id });
    if (!diver || !elsewhere) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });

    await db.insert(formDrafts).values({
      shopId: other.id,
      personId: elsewhere.id,
      form: "new_diver",
      fields: { fullName: "Nadia Haddad", email: shared },
    });

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const theirs = await db.select().from(formDrafts).where(eq(formDrafts.shopId, other.id));
    expect(theirs).toHaveLength(1);
    expect(theirs[0]?.fields.email).toBe(shared);
  });
});

describe("anonymizeDiver — who may erase", () => {
  it("refuses a manager who is not the owner, and erases nothing", async () => {
    const { db, shop, owner } = await erasureFixtures();
    await demoteOwnerToManager(db, owner.id);
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Marta Quiroga", email: "marta@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });

    expect(
      await anonymizeDiver(db, { shopId: shop.id, personId: diver.id, actorPersonId: owner.id }),
    ).toEqual({ ok: false, reason: "not_authorized" });

    const [after] = await db
      .select({
        fullName: peopleWithRemoved.fullName,
        email: peopleWithRemoved.email,
        anonymizedAt: peopleWithRemoved.anonymizedAt,
      })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, diver.id));
    expect(after).toEqual({
      fullName: "Marta Quiroga",
      email: "marta@example.com",
      anonymizedAt: null,
    });
  });
});
