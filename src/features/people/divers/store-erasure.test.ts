import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import {
  activityEvents,
  bookingCapabilities,
  bookingPayments,
  bookings,
  capabilities,
  cards,
  interests,
  internalNotes,
  mediaDeletionAttempts,
  notificationDeliveries,
  notificationSendQueue,
  orders,
  peopleWithRemoved,
  personRoles,
  priorVisits,
  recapPhotos,
  rentalFitProfiles,
  rollCallEventsBothSubjects,
  tripReviews,
  waiverRecords,
} from "@/db/schema/index";
import { ANONYMIZED_PERSON_NAME } from "@/features/records/anonymization";
import { anonymizeDiver } from "@/features/records/anonymize";
import { ACTIVITY_REDACTED } from "@/lib/records/activity";
import { verifyWaiverIntegrity } from "@/lib/waivers/waiver-integrity";
import { fileScopedShopContext, seededShopContext, type TestShop } from "@/test/db";
import { insertCard, insertRoles, insertShop, insertUserAccount } from "@/test/rows";
import { createDiver, restoreDiver } from "./store";
import { BLOB, erasableDiverIn, personIdByName } from "./store-erasure.test-support";

const ctx = fileScopedShopContext();

const erasableDiver = (override?: { db: AppDb; shop: TestShop }) =>
  erasableDiverIn(override ?? ctx);

describe("diver erasure", () => {
  it("scrubs every table that holds the diver's identity or medical data", async () => {
    const { db, shop, diver, ownerId, bookingId, waiverId, elenaInquiryId } = await erasableDiver();

    const result = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: ownerId,
    });
    expect(result).toMatchObject({ ok: true, alreadyAnonymized: false });

    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, diver.id));
    expect(person).toMatchObject({
      fullName: ANONYMIZED_PERSON_NAME,
      email: null,
      phone: null,
      emergencyContactName: null,
      emergencyContactPhone: null,
      dateOfBirth: null,
      diveInsurance: null,
      locale: null,
      courtesyEmailOptOutAt: null,
      anonymizedByPersonId: ownerId,
    });
    expect(person?.anonymizedAt).toBeInstanceOf(Date);
    // Erasure removes them from the active roster in the same breath — the
    // check constraint requires it, and a live person with no name is nonsense.
    expect(person?.deletedAt).toBeInstanceOf(Date);
    expect(
      await db.select().from(personRoles).where(eq(personRoles.personId, diver.id)),
    ).toHaveLength(0);

    const [waiver] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, waiverId));
    expect(waiver).toMatchObject({
      signedName: null,
      medicalAnswers: null,
      importedFromLabel: null,
      importSourceDocumentUrl: null,
      importSourceMedicalDocumentUrl: null,
      startedAt: null,
    });

    const [levelCard] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, diver.id)));
    expect(levelCard?.identifier).not.toContain("ELENA");
    expect(levelCard).toMatchObject({
      reviewNote: null,
      importedFromLabel: null,
      // The sighting survives: agency, level, and status are what the shop
      // checked, not who it belonged to.
      agency: "padi",
      level: "open_water",
      status: "verified",
    });
    expect(levelCard?.deletedAt).toBeInstanceOf(Date);

    const [specialtyCard] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "specialty"), eq(cards.personId, diver.id)));
    expect(specialtyCard?.identifier).not.toContain("ELENA");
    expect(specialtyCard).toMatchObject({ reviewNote: null });

    const [nitroxCard] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, diver.id)));
    expect(nitroxCard?.identifier).not.toContain("ELENA");
    expect(nitroxCard).toMatchObject({ reviewNote: null, importedFromLabel: null });

    expect(
      await db.select().from(rentalFitProfiles).where(eq(rentalFitProfiles.personId, diver.id)),
    ).toHaveLength(0);
    expect(
      await db.select().from(internalNotes).where(eq(internalNotes.personId, diver.id)),
    ).toHaveLength(0);
    expect(await db.select().from(interests).where(eq(interests.personId, diver.id))).toEqual([]);
    // Every link that opens something of hers goes; her calendar feed, a staff
    // credential, is revoked and stays as the record of it (asserted below).
    const linksLeft = await db.select({ purpose: capabilities.purpose }).from(capabilities);
    expect(linksLeft).toEqual([{ purpose: "calendar_assignments" }]);
    // Who a deal went to is the departure row it was copied onto, deleted whole
    // with the diver (the interests assertion above): no address is kept anywhere on it.
    expect(
      await db.select().from(recapPhotos).where(eq(recapPhotos.bookingId, bookingId)),
    ).toHaveLength(0);

    const [booking] = await db.select().from(bookings).where(eq(bookings.id, bookingId));
    expect(booking?.diveIntent).toBeNull();
    expect(booking?.reEntryAsk).toBeNull();

    // Both the booking-scoped event and the diver-scoped one with a null
    // booking_id — the latter is only reachable by matching the stored name.
    const events = await db.select().from(activityEvents).where(eq(activityEvents.shopId, shop.id));
    expect(events.filter((row) => row.code === ACTIVITY_REDACTED.code)).toHaveLength(2);
    expect(
      events.filter((row) => Object.values(row.params).some((v) => v.includes("Erasure Elena"))),
    ).toEqual([]);

    const [rollCall] = await db
      .select()
      .from(rollCallEventsBothSubjects)
      .where(eq(rollCallEventsBothSubjects.bookingId, bookingId));
    expect(rollCall?.status).toBe("boarded");

    const [payment] = await db
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.bookingId, bookingId));
    expect(payment).toMatchObject({ note: null, status: "paid", amountCents: 13000 });

    const [visit] = await db.select().from(priorVisits).where(eq(priorVisits.personId, diver.id));
    expect(visit).toMatchObject({
      title: null,
      statusLabel: null,
      amountLabel: null,
      sourceLabel: null,
      sourceReference: null,
    });
    expect(visit?.dedupeKey).not.toContain("ELENA");
    expect(visit?.visitedOn).toBe("2024-06-01");

    const [review] = await db.select().from(tripReviews).where(eq(tripReviews.personId, diver.id));
    expect(review).toMatchObject({ comment: null, publishedAt: null });

    const [order] = await db.select().from(orders).where(eq(orders.personId, diver.id));
    expect(order).toMatchObject({ hostedInvoiceUrl: null, invoicePdfUrl: null });
    // Documented residual: Stripe's own pointers are NOT NULL and cannot be
    // rewritten from here — see ADR 20260802-diver-data-erasure.
    expect(order?.stripeCustomerId).toBe("cus_elena");

    // Every send's row is scrubbed, not only the latest; the provider's
    // status *code* is not prose and stays.
    const deliveries = await db
      .select()
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.bookingId, bookingId));
    expect(deliveries).toHaveLength(2);
    for (const delivery of deliveries) {
      expect(delivery).toMatchObject({ providerDetail: null, sendError: null });
    }
    expect(deliveries.map((delivery) => delivery.sendErrorCode)).toContain("bounced");

    const queued = await db
      .select({ idempotencyKey: notificationSendQueue.idempotencyKey })
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(queued.map((row) => row.idempotencyKey)).toEqual(["erasure-someone-else-entirely"]);

    const [feed] = await db.select().from(capabilities).where(eq(capabilities.personId, diver.id));
    expect(feed?.revokedAt).toBeInstanceOf(Date);

    const [capability] = await db
      .select()
      .from(bookingCapabilities)
      .where(eq(bookingCapabilities.bookingId, bookingId));
    expect(capability?.revokedAt).toBeInstanceOf(Date);

    // Date interests are swept by `person_id`, then by the email and phone the diver
    // supplied. Elena's has no `person_id` (the fixture writes it straight into
    // the table), so it is the email/phone sweep that has to reach it.
    const inquiries = await db
      .select()
      .from(interests)
      .where(and(eq(interests.shopId, shop.id), eq(interests.scope, "date")));
    expect(inquiries).not.toHaveLength(0);
    const elena = inquiries.find((row) => row.id === elenaInquiryId);
    expect(elena).toBeDefined();
    expect(elena).toMatchObject({ name: null, email: null, phone: null, message: null });

    const bystanders = inquiries.filter((row) => row.id !== elenaInquiryId);
    expect(bystanders.length).toBeGreaterThan(0);
    expect(bystanders.some((row) => row.name !== null)).toBe(true);
    expect(bystanders.some((row) => row.message !== null)).toBe(true);
    expect(bystanders.some((row) => row.phone !== null)).toBe(true);
  });

  it("retires every blob it drops a URL for through the media-deletion ledger", async () => {
    const { db, shop, diver, ownerId } = await erasableDiver();
    const result = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: ownerId,
    });
    if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

    const queued = await db
      .select()
      .from(mediaDeletionAttempts)
      .where(eq(mediaDeletionAttempts.shopId, shop.id));
    expect(queued.map((row) => row.url).sort()).toEqual(
      [
        `${BLOB}/recap/elena-1.jpg`,
        `${BLOB}/waivers/elena-medical.pdf`,
        `${BLOB}/waivers/elena-release.pdf`,
      ].sort(),
    );
    // No `certification_card`: a card has carried no photograph since ADR
    // 20260811-retire-the-digital-card dropped the column, so erasure has
    // nothing of that kind left to queue.
    expect(new Set(queued.map((row) => row.kind))).toEqual(
      new Set(["recap_photo", "waiver_document"]),
    );
    expect(queued.every((row) => row.status === "failed" && row.purgeVersions)).toBe(true);
    expect(result.owedMediaDeletions).toBe(queued.length);
    expect(result.queuedMediaDeletions).toBe(queued.length);
  });

  it("keeps the signed evidence skeleton byte-for-byte and re-seals it as valid under v2", async () => {
    const { db, shop, diver, ownerId, waiverId } = await erasableDiver();
    const [before] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, waiverId));
    if (!before) throw new Error("waiver record missing");
    expect(verifyWaiverIntegrity(before)).toBe("valid");

    const result = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: ownerId,
    });
    if (!result.ok) throw new Error(`erasure refused: ${result.reason}`);

    const [after] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, waiverId));
    if (!after) throw new Error("waiver record vanished");

    // The skeleton the ADR promises survives, unchanged.
    expect(after.id).toBe(before.id);
    expect(after.shopId).toBe(before.shopId);
    expect(after.bookingId).toBe(before.bookingId);
    expect(after.personId).toBe(before.personId);
    expect(after.templateId).toBe(before.templateId);
    expect(after.templateTitle).toBe(before.templateTitle);
    expect(after.templateVersion).toBe(before.templateVersion);
    expect(after.templateBody).toBe(before.templateBody);
    expect(after.status).toBe(before.status);
    expect(after.signatureMethod).toBe(before.signatureMethod);
    expect(after.recordedByPersonId).toBe(before.recordedByPersonId);
    expect(after.consentedAt?.getTime()).toBe(before.consentedAt?.getTime());
    expect(after.signedAt?.getTime()).toBe(before.signedAt?.getTime());
    expect(after.completedAt?.getTime()).toBe(before.completedAt?.getTime());
    expect(after.createdAt.getTime()).toBe(before.createdAt.getTime());

    // And it verifies — as erased, not as tampered.
    expect(after.integrityVersion).toBe(2);
    expect(after.integrityHash).not.toBe(before.integrityHash);
    expect(verifyWaiverIntegrity(after)).toBe("valid");
    expect(after.anonymizedByPersonId).toBe(ownerId);
    expect(after.anonymizedAt).toBeInstanceOf(Date);
  });

  it("is idempotent — a replayed call changes nothing", async () => {
    const { db, shop, diver, ownerId, waiverId } = await erasableDiver();
    const first = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: ownerId,
    });
    if (!first.ok) throw new Error("first erasure refused");
    const [afterFirst] = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.id, waiverId));
    const [personAfterFirst] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, diver.id));

    const second = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: ownerId,
    });
    expect(second).toEqual({
      ok: true,
      alreadyAnonymized: true,
      queuedMediaDeletions: 0,
      owedMediaDeletions: first.queuedMediaDeletions,
      owedProcessorErasures: 0,
    });

    const [afterSecond] = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.id, waiverId));
    const [personAfterSecond] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, diver.id));
    expect(afterSecond).toEqual(afterFirst);
    expect(personAfterSecond).toEqual(personAfterFirst);
    // No second round of blob deletions was queued.
    expect(
      await db
        .select()
        .from(mediaDeletionAttempts)
        .where(eq(mediaDeletionAttempts.shopId, shop.id)),
    ).toHaveLength(first.queuedMediaDeletions);
  });

  /**
   * The one test in this file that needs a **committed** database rather than
   * the file-scoped transaction, and for a reason worth naming: it provokes a
   * database error on purpose (`.rejects.toThrow()` on the restore) and then
   * keeps querying. Postgres aborts the *whole* transaction on a failed
   * statement — `current transaction is aborted, commands ignored until end of
   * transaction block` (25P02) — so inside a transaction every line after the
   * expected rejection fails too. In autocommit only the failing statement
   * fails, which is what this assertion is written against.
   */
  it("cannot be restored, by the caller or by the database", async () => {
    const own = await seededShopContext();
    const { db, shop, diver, ownerId } = await erasableDiver(own);
    const result = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: ownerId,
    });
    if (!result.ok) throw new Error("erasure refused");

    expect(await restoreDiver(db, shop.id, diver.id)).toBe(false);
    // Structural, not conventional: the roster's undo affordance calls
    // restoreDiver, but a future caller that skips it is refused anyway.
    await expect(
      db
        .update(peopleWithRemoved)
        .set({ deletedAt: null })
        .where(eq(peopleWithRemoved.id, diver.id)),
    ).rejects.toThrow();
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, diver.id));
    expect(person?.deletedAt).toBeInstanceOf(Date);
  });

  it("refuses anyone who is not a live owner of this shop", async () => {
    const { db, shop, diver } = await erasableDiver();
    // A manager may remove a diver; only an owner may erase one.
    const managerOnly = await createDiver(db, { shopId: shop.id, fullName: "Manager Mo" });
    if (!managerOnly) throw new Error("staff insert failed");
    await insertRoles(db, managerOnly.id, "manager");
    await insertUserAccount(db, managerOnly.id, { email: "mo@example.com" });
    expect(
      await anonymizeDiver(db, {
        shopId: shop.id,
        personId: diver.id,
        actorPersonId: managerOnly.id,
      }),
    ).toEqual({ ok: false, reason: "not_authorized" });

    // The captain is staff, but not an owner.
    const captainId = await personIdByName(db, shop.id, "Sal Moretti");
    expect(
      await anonymizeDiver(db, { shopId: shop.id, personId: diver.id, actorPersonId: captainId }),
    ).toEqual({ ok: false, reason: "not_authorized" });

    const [untouched] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, diver.id));
    expect(untouched?.fullName).toBe("Erasure Elena");
    expect(untouched?.anonymizedAt).toBeNull();
  });

  it("refuses to erase a staff member or the acting owner themselves", async () => {
    const { db, shop, ownerId, captainId } = await erasableDiver();
    expect(
      await anonymizeDiver(db, { shopId: shop.id, personId: captainId, actorPersonId: ownerId }),
    ).toEqual({ ok: false, reason: "staff_member" });
    expect(
      await anonymizeDiver(db, { shopId: shop.id, personId: ownerId, actorPersonId: ownerId }),
    ).toEqual({ ok: false, reason: "self" });
  });

  it("is tenant-scoped and cannot reach another shop's diver", async () => {
    const { db, shop, ownerId } = await erasableDiver();
    const rival = await insertShop(db, {
      name: "Rival Reef",
      slug: "rival-reef-erasure",
      timezone: "UTC",
    });
    const rivalDiver = await createDiver(db, { shopId: rival.id, fullName: "Rival Rae" });
    if (!rivalDiver) throw new Error("rival diver insert failed");

    // The owner's own shop id is what scopes the write — the person id alone
    // never is.
    expect(
      await anonymizeDiver(db, {
        shopId: shop.id,
        personId: rivalDiver.id,
        actorPersonId: ownerId,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    // And naming the rival's shop does not lend the owner authority there.
    expect(
      await anonymizeDiver(db, {
        shopId: rival.id,
        personId: rivalDiver.id,
        actorPersonId: ownerId,
      }),
    ).toEqual({ ok: false, reason: "not_authorized" });

    const [rae] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, rivalDiver.id));
    expect(rae?.fullName).toBe("Rival Rae");
    expect(rae?.anonymizedAt).toBeNull();
  });

  it("leaves the shop's other divers entirely alone", async () => {
    const { db, shop, diver, ownerId } = await erasableDiver();
    const bystander = await createDiver(db, {
      shopId: shop.id,
      fullName: "Bystander Bea",
      email: "bea@example.com",
      phone: "+1 305 555 0199",
    });
    if (!bystander) throw new Error("bystander insert failed");
    await insertCard(
      db,
      { shopId: shop.id, personId: bystander.id },
      { kind: "level", agency: "padi", level: "open_water", identifier: "PADI-BEA-1" },
    );

    const result = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: ownerId,
    });
    if (!result.ok) throw new Error("erasure refused");

    const [bea] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, bystander.id));
    expect(bea).toMatchObject({ fullName: "Bystander Bea", email: "bea@example.com" });
    const [beaCard] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, bystander.id)));
    expect(beaCard).toMatchObject({ identifier: "PADI-BEA-1", deletedAt: null });
  });
});
