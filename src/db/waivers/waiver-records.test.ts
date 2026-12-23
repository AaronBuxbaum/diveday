import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/db/client";
import { includingRemoved, peopleWithRemoved, waiverRecords } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { ACTIONABLE_PROVIDER_STATUSES } from "@/lib/messages/notifications/events";
import {
  computeWaiverIntegrityHash,
  WAIVER_INTEGRITY_VERSION_SIGNED,
} from "@/lib/waivers/waiver-integrity";
import { fileScopedShopContext } from "@/test/db";
import { now, waiverContextFor } from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import {
  answerMedicalReferral,
  eraseWaiverGuardianEmail,
  eraseWaiverRecordsOf,
  forgetWaiverMessageIds,
  issueWaiverRecord,
  markWaiverStarted,
  moveUnsignedWaiverLinks,
  recordDiverMedicalForm,
  recordSignedWaiver,
  recordWaiverDeliveryAttempt,
  recordWaiverProviderStatus,
  recordWaiverSealVerdict,
  refileWaiverRecord,
  releaseDiverMedicalFormFrom,
  retireDeclinedMedicalReview,
  sealWaiverRecord,
  signPendingWaiver,
  supersedeLiveWaivers,
  withdrawDiverMedicalForm,
} from "./waiver-records";

const fileCtx = fileScopedShopContext();
const waiverContext = waiverContextFor(fileCtx);
const later = new Date(now.getTime() + 60_000);
const earlier = new Date(now.getTime() - 60_000);
const OTHER_SHOP = "00000000-0000-4000-8000-000000000000";

async function world() {
  const base = await waiverContext();
  const [, second] = await getTripRoster(base.db, base.shop.id, base.trip.id);
  if (!second) throw new Error("demo trip needs two seats");
  const copy = {
    templateId: base.template.id,
    templateTitle: base.template.title,
    templateVersion: base.template.version,
    templateGeneration: base.template.materialGeneration,
    templateBody: base.template.body,
  };
  const issue = async (seat: { bookingId: string | null; personId: string }) => {
    const record = await issueWaiverRecord(base.db, {
      shopId: base.shop.id,
      ...seat,
      ...copy,
    });
    if (!record) throw new Error("no record issued");
    return record.id;
  };
  const seatOne = { bookingId: base.booking.id, personId: base.booking.personId };
  const seatTwo = { bookingId: second.booking.id, personId: second.booking.personId };
  await supersedeLiveWaivers(
    base.db,
    { shopId: base.shop.id, bookingIds: [seatOne.bookingId, seatTwo.bookingId] },
    earlier,
  );
  const key = (waiverRecordId: string) => ({ shopId: base.shop.id, waiverRecordId });
  return { ...base, copy, issue, key, seatOne, seatTwo };
}

async function rowOf(db: DbExecutor, id: string) {
  const [row] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, id));
  if (!row) throw new Error(`record ${id} missing`);
  return row;
}

function answered(personId: string, outcome: "cleared" | "declined") {
  const evidence = {
    medicalClearanceEvaluatedOn: "2026-07-17",
    medicalClearancePhysicianName: "Dr. Model",
  };
  return outcome === "cleared"
    ? { medicalClearedAt: now, medicalClearedByPersonId: personId, ...evidence }
    : {
        medicalClearanceDeclinedAt: now,
        medicalClearanceDeclinedByPersonId: personId,
        ...evidence,
      };
}

async function asMedicalReview(db: DbExecutor, id: string, changes = {}) {
  await db
    .update(waiverRecords)
    .set({
      status: "medical_review",
      medicalReviewRequired: true,
      signedName: "Model Diver",
      signatureMethod: "typed_consent",
      consentedAt: now,
      signedAt: now,
      completedAt: now,
      ...changes,
    })
    .where(eq(waiverRecords.id, id));
}

describe("issuing and signing a waiver record", () => {
  it("issues a pending record and returns its id", async () => {
    const { db, issue, seatOne } = await world();
    const id = await issue(seatOne);
    expect(await rowOf(db, id)).toMatchObject({ status: "pending", supersededAt: null });
  });

  it("records a signature made at the desk and returns the whole row", async () => {
    const { db, shop, copy, seatOne } = await world();
    const record = await recordSignedWaiver(db, shop.id, {
      ...seatOne,
      ...copy,
      status: "completed",
      signedName: "Desk Signer",
      signatureMethod: "in_person_attested",
      consentedAt: now,
      signedAt: now,
      completedAt: now,
    });
    expect(record).toMatchObject({ status: "completed", signedName: "Desk Signer" });
  });

  it("marks a pending record started once, keeping the first time", async () => {
    const { db, key, issue, seatOne } = await world();
    const id = await issue(seatOne);
    expect(await markWaiverStarted(db, key(id), now)).toEqual({ id });
    await markWaiverStarted(db, key(id), later);
    expect((await rowOf(db, id)).startedAt).toEqual(now);
  });

  it("signs a pending record once and refuses a second signature", async () => {
    const { db, key, issue, seatOne } = await world();
    const id = await issue(seatOne);
    const signature = {
      status: "completed" as const,
      signedName: "Model Diver",
      signatureMethod: "typed_consent" as const,
      consentedAt: now,
      signedAt: now,
      medicalReviewRequired: false,
      completedAt: now,
    };
    expect(await signPendingWaiver(db, key(id), signature)).toMatchObject({
      id,
      status: "completed",
      signedName: "Model Diver",
    });
    expect(await signPendingWaiver(db, key(id), signature)).toBeUndefined();
    expect(await markWaiverStarted(db, key(id), now)).toBeUndefined();
  });

  it("seals a signed record and caches a passing verdict", async () => {
    const { db, key, issue, seatOne } = await world();
    const id = await issue(seatOne);
    await signPendingWaiver(db, key(id), {
      status: "completed",
      signedName: "Model Diver",
      signatureMethod: "typed_consent",
      consentedAt: now,
      signedAt: now,
      completedAt: now,
    });
    const signed = await rowOf(db, id);
    const sealed = {
      ...signed,
      integrityHash: computeWaiverIntegrityHash(signed),
      integrityVersion: WAIVER_INTEGRITY_VERSION_SIGNED,
    };
    await sealWaiverRecord(db, key(id), sealed, later);
    expect(await rowOf(db, id)).toMatchObject({
      integrityHash: sealed.integrityHash,
      integrityVersion: WAIVER_INTEGRITY_VERSION_SIGNED,
      integrityValid: true,
      integrityCheckedAt: later,
    });
    await recordWaiverSealVerdict(db, key(id), { integrityValid: false, integrityCheckedAt: now });
    expect(await rowOf(db, id)).toMatchObject({ integrityValid: false, integrityCheckedAt: now });
  });
});

describe("superseding live waiver records", () => {
  it("supersedes the live records on the named seats and nothing else", async () => {
    const { db, shop, issue, seatOne, seatTwo } = await world();
    const one = await issue(seatOne);
    const two = await issue(seatTwo);
    await supersedeLiveWaivers(db, { shopId: shop.id, bookingIds: [seatOne.bookingId] }, now);
    expect((await rowOf(db, one)).supersededAt).toEqual(now);
    expect((await rowOf(db, two)).supersededAt).toBeNull();
    await supersedeLiveWaivers(db, { shopId: shop.id, bookingIds: [seatOne.bookingId] }, later);
    expect((await rowOf(db, one)).supersededAt).toEqual(now);
  });

  it("spares the claimant's own record on a seat", async () => {
    const { db, shop, issue, seatOne, seatTwo } = await world();
    const theirs = await issue(seatOne);
    const placeholder = await issue(seatTwo);
    await supersedeLiveWaivers(
      db,
      {
        shopId: shop.id,
        bookingIds: [seatOne.bookingId, seatTwo.bookingId],
        exceptPersonId: seatOne.personId,
      },
      now,
    );
    expect((await rowOf(db, theirs)).supersededAt).toBeNull();
    expect((await rowOf(db, placeholder)).supersededAt).toEqual(now);
  });

  it("supersedes a diver's records of no seat, leaving their seat's record", async () => {
    const { db, shop, issue, seatOne } = await world();
    const seat = await issue(seatOne);
    const loose = await issue({ bookingId: null, personId: seatOne.personId });
    await supersedeLiveWaivers(db, { shopId: shop.id, unattachedOf: seatOne.personId }, now);
    expect((await rowOf(db, loose)).supersededAt).toEqual(now);
    expect((await rowOf(db, seat)).supersededAt).toBeNull();
  });

  it("supersedes only the named records of a diver", async () => {
    const { db, shop, issue, seatOne } = await world();
    const named = await issue({ bookingId: null, personId: seatOne.personId });
    const kept = await issue(seatOne);
    await supersedeLiveWaivers(
      db,
      { shopId: shop.id, personId: seatOne.personId, recordIds: [named] },
      now,
    );
    expect((await rowOf(db, named)).supersededAt).toEqual(now);
    expect((await rowOf(db, kept)).supersededAt).toBeNull();
  });

  it("retires a declined referral on a seat and names whose it was", async () => {
    const { db, shop, issue, seatOne, seatTwo } = await world();
    const declined = await issue(seatOne);
    await asMedicalReview(db, declined, answered(seatTwo.personId, "declined"));
    const waiting = await issue(seatTwo);
    await asMedicalReview(db, waiting);
    expect(
      await retireDeclinedMedicalReview(db, { shopId: shop.id, bookingId: seatOne.bookingId, now }),
    ).toEqual([{ personId: seatOne.personId }]);
    expect(
      await retireDeclinedMedicalReview(db, { shopId: shop.id, bookingId: seatTwo.bookingId, now }),
    ).toEqual([]);
    expect((await rowOf(db, waiting)).supersededAt).toBeNull();
  });

  it("retires every declined referral of one diver, and no other diver's", async () => {
    const { db, shop, issue, seatOne, seatTwo } = await world();
    const mine = await issue(seatOne);
    await asMedicalReview(db, mine, answered(seatTwo.personId, "declined"));
    const theirs = await issue(seatTwo);
    await asMedicalReview(db, theirs, answered(seatOne.personId, "declined"));
    expect(
      await retireDeclinedMedicalReview(db, { shopId: shop.id, personId: seatOne.personId, now }),
    ).toEqual([{ personId: seatOne.personId }]);
    expect((await rowOf(db, theirs)).supersededAt).toBeNull();
  });
});

describe("the physician's answer and the diver's doctor's form", () => {
  it("records one answer to a referral and refuses a second either way", async () => {
    const { db, key, issue, seatOne, seatTwo } = await world();
    const staff = seatTwo.personId;
    const id = await issue(seatOne);
    await asMedicalReview(db, id);
    expect(await answerMedicalReferral(db, key(id), answered(staff, "cleared"))).toEqual({ id });
    expect(await answerMedicalReferral(db, key(id), answered(staff, "declined"))).toBeUndefined();
    const declined = await issue(seatTwo);
    await asMedicalReview(db, declined, answered(staff, "declined"));
    expect(
      await answerMedicalReferral(db, key(declined), answered(staff, "cleared")),
    ).toBeUndefined();
  });

  it("attaches the diver's form once, only through the contact the link was read with", async () => {
    const { db, key, issue, seatOne } = await world();
    const id = await issue(seatOne);
    await asMedicalReview(db, id);
    const [contact] = await db
      .select({ email: peopleWithRemoved.email, phone: peopleWithRemoved.phone })
      .from(includingRemoved(peopleWithRemoved))
      .where(eq(peopleWithRemoved.id, seatOne.personId));
    if (!contact) throw new Error("seat diver missing");
    const record = key(id);
    const form = { url: "forms/one.pdf", sentAt: now };
    const stale = { email: "someone.else@example.com", phone: contact.phone };
    expect(await recordDiverMedicalForm(db, record, form, stale)).toBeUndefined();
    expect(await recordDiverMedicalForm(db, record, form, contact)).toEqual({ id });
    expect(
      await recordDiverMedicalForm(db, record, { url: "forms/two.pdf", sentAt: later }, contact),
    ).toBeUndefined();
    expect(await releaseDiverMedicalFormFrom(db, key(id), "forms/x.pdf")).toBeUndefined();
    expect(await releaseDiverMedicalFormFrom(db, key(id), form.url)).toEqual({ id });
    expect((await rowOf(db, id)).diverMedicalFormUrl).toBeNull();
  });

  it("withdraws the diver's form and the time it was sent", async () => {
    const { db, key, issue, seatOne } = await world();
    const id = await issue(seatOne);
    await asMedicalReview(db, id, {
      diverMedicalFormUrl: "forms/a.pdf",
      diverMedicalFormSentAt: now,
    });
    await withdrawDiverMedicalForm(db, key(id));
    expect(await rowOf(db, id)).toMatchObject({
      diverMedicalFormUrl: null,
      diverMedicalFormSentAt: null,
    });
  });
});

describe("how the link reached the diver", () => {
  it("records a delivery attempt only on the caller's shop and the expected diver", async () => {
    const { db, shop, issue, seatOne, seatTwo } = await world();
    const id = await issue(seatOne);
    const attempt = { deliveryStatus: "sent" as const, deliveryProviderMessageId: "msg-1" };
    expect(
      await recordWaiverDeliveryAttempt(db, { waiverRecordId: id, shopId: OTHER_SHOP }, attempt),
    ).toBeUndefined();
    expect(
      await recordWaiverDeliveryAttempt(
        db,
        { waiverRecordId: id, shopId: shop.id, personId: seatTwo.personId },
        attempt,
      ),
    ).toBeUndefined();
    expect(
      await recordWaiverDeliveryAttempt(
        db,
        { waiverRecordId: id, shopId: shop.id, personId: seatOne.personId },
        attempt,
      ),
    ).toEqual({ id });
    expect((await rowOf(db, id)).deliveryProviderMessageId).toBe("msg-1");
  });

  it("takes a newer provider status, ignores an older one, and keeps a bounce over a softer word", async () => {
    const { db, key, shop, issue, seatOne } = await world();
    const id = await issue(seatOne);
    await recordWaiverDeliveryAttempt(db, key(id), {
      deliveryStatus: "sent",
      deliveryProviderMessageId: "msg-2",
    });
    const event = { providerMessageId: "msg-2", shopId: shop.id, detail: null };
    expect(
      await recordWaiverProviderStatus(db, { ...event, status: "bounced", occurredAt: later }),
    ).toEqual({ id });
    expect(
      await recordWaiverProviderStatus(db, { ...event, status: "delivered", occurredAt: now }),
    ).toBeUndefined();
    const softer = { ...event, status: "delivered" as const, occurredAt: later };
    expect(
      await recordWaiverProviderStatus(db, {
        ...softer,
        softerVerdictKeeps: ACTIONABLE_PROVIDER_STATUSES,
      }),
    ).toBeUndefined();
    expect(await recordWaiverProviderStatus(db, softer)).toEqual({ id });
    expect((await rowOf(db, id)).deliveryProviderStatus).toBe("delivered");
  });
});

describe("moving and refiling waiver records", () => {
  it("moves unsigned links on the seats to the matched diver, leaving signed ones", async () => {
    const { db, shop, issue, seatOne, seatTwo } = await world();
    const unsigned = await issue(seatOne);
    const signed = await issue({ ...seatTwo, personId: seatOne.personId });
    await asMedicalReview(db, signed);
    const moved = await moveUnsignedWaiverLinks(db, {
      shopId: shop.id,
      bookingIds: [seatOne.bookingId, seatTwo.bookingId],
      fromPersonId: seatOne.personId,
      toPersonId: seatTwo.personId,
      actorPersonId: seatTwo.personId,
      now,
    });
    expect(moved).toEqual([{ id: unsigned }]);
    expect(await rowOf(db, unsigned)).toMatchObject({
      personId: seatTwo.personId,
      movedFromPersonId: seatOne.personId,
    });
    expect((await rowOf(db, signed)).personId).toBe(seatOne.personId);
  });

  it("refiles a record under another diver and retires an unsigned link of no seat", async () => {
    const { db, key, shop, issue, seatOne, seatTwo } = await world();
    const refile = async (id: string) => {
      const record = await rowOf(db, id);
      const moved = {
        ...record,
        personId: seatTwo.personId,
        movedFromPersonId: record.personId,
        movedAt: now,
        movedByPersonId: seatTwo.personId,
      };
      await refileWaiverRecord(db, key(id), { moved, now: later });
      return rowOf(db, id);
    };
    const loose = await issue({ bookingId: null, personId: seatOne.personId });
    expect(await refile(loose)).toMatchObject({
      personId: seatTwo.personId,
      supersededAt: later,
    });
    const onSeat = await issue(seatOne);
    expect((await refile(onSeat)).supersededAt).toBeNull();
    const signedLoose = await issue({ bookingId: null, personId: seatOne.personId });
    await asMedicalReview(db, signedLoose);
    expect((await refile(signedLoose)).supersededAt).toBeNull();
    const retired = await issue({ bookingId: null, personId: seatOne.personId });
    await supersedeLiveWaivers(db, { shopId: shop.id, unattachedOf: seatOne.personId }, now);
    expect((await refile(retired)).supersededAt).toEqual(now);
  });
});

describe("erasing a waiver record", () => {
  it("strips every record of the diver and supersedes only one still waiting to be signed", async () => {
    const { db, shop, issue, seatOne, seatTwo } = await world();
    const old = await issue(seatOne);
    await supersedeLiveWaivers(db, { shopId: shop.id, bookingIds: [seatOne.bookingId] }, later);
    const pending = await issue(seatOne);
    const erased = await eraseWaiverRecordsOf(
      db,
      { shopId: shop.id, personId: seatOne.personId },
      { now, actorPersonId: seatTwo.personId },
    );
    expect(erased.find((row) => row.id === pending)).toMatchObject({
      supersededAt: now,
      anonymizedAt: now,
      signedName: null,
    });
    expect(erased.find((row) => row.id === old)).toMatchObject({
      supersededAt: later,
      anonymizedAt: now,
    });
    const signed = await issue(seatTwo);
    await asMedicalReview(db, signed);
    const kept = await eraseWaiverRecordsOf(
      db,
      { shopId: shop.id, personId: seatTwo.personId },
      { now, actorPersonId: null },
    );
    expect(kept.find((row) => row.id === signed)).toMatchObject({
      supersededAt: null,
      anonymizedAt: now,
    });
  });

  it("erases a guardian's address and stamps who did it", async () => {
    const { db, key, issue, seatOne, seatTwo } = await world();
    const id = await issue(seatOne);
    await db
      .update(waiverRecords)
      .set({ guardianEmail: "guardian@example.com" })
      .where(eq(waiverRecords.id, id));
    const written = { ...(await rowOf(db, id)), guardianEmail: null };
    await eraseWaiverGuardianEmail(db, key(id), {
      actorPersonId: seatTwo.personId,
      now,
      written,
    });
    expect(await rowOf(db, id)).toMatchObject({
      guardianEmail: null,
      guardianEmailErasedAt: now,
      guardianEmailErasedByPersonId: seatTwo.personId,
    });
  });

  it("rewrites a diver's delivery message ids and leaves another diver's", async () => {
    const { db, key, shop, issue, seatOne, seatTwo } = await world();
    const mine = await issue(seatOne);
    const theirs = await issue(seatTwo);
    for (const id of [mine, theirs]) {
      await recordWaiverDeliveryAttempt(db, key(id), {
        deliveryStatus: "sent",
        deliveryProviderMessageId: "wamid.keep",
      });
    }
    await forgetWaiverMessageIds(db, {
      shopId: shop.id,
      personId: seatOne.personId,
      forgotten: () => sql`'forgotten'`,
      unforgotten: (column) => sql`${column} <> 'forgotten'`,
    });
    expect((await rowOf(db, mine)).deliveryProviderMessageId).toBe("forgotten");
    expect((await rowOf(db, theirs)).deliveryProviderMessageId).toBe("wamid.keep");
  });
});
