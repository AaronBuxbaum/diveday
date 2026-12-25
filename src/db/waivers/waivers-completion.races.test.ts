import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { DbExecutor } from "@/db/client";
import {
  bookings,
  capabilities,
  peopleWithRemoved,
  waiverDrafts,
  waiverRecords,
  waiverTemplates,
} from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import { insertPerson } from "@/test/rows";
import {
  clearAnswers,
  issueCounterLink,
  medicalReferralAnswers,
  now,
  waiverContextFor,
} from "@/test/substrate-fixtures/db/waivers-test-fixtures";
import {
  closedCounterCode,
  doorNeedsDeskGuardian,
  threadWaiverAwaitsPhysician,
  waiverLinkDoor,
} from "./waiver-doors";
import { recordPersonEmergencyContact } from "./waiver-emergency-contacts";
import { completeWaiver, recordWaiverDraft } from "./waivers-completion";
import { issueWaiverRequest } from "./waivers-requests";

const waiverContext = waiverContextFor(fileScopedShopContext());

const contact = { name: "Marisol Quinn", phone: "+1 305 555 0144" };
const draft = { acknowledged: false, medicalAnswers: clearAnswers, now };
const LOCK = / for (no key )?update/;
const SEAT_READ = /from "waiver_records" inner join "bookings"/;
const RECORD_WRITE = /^update "waiver_records"/;

async function openSeat() {
  const context = await waiverContext();
  const { db, shop, booking, person } = context;
  const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId: booking.id, now });
  if (!issued.ok) throw new Error(`release refused: ${issued.reason}`);
  const change = {
    release: (set: Partial<typeof waiverRecords.$inferInsert>) => (executor: DbExecutor) =>
      executor.update(waiverRecords).set(set).where(eq(waiverRecords.id, issued.recordId)),
    seat: (set: Partial<typeof bookings.$inferInsert>) => (executor: DbExecutor) =>
      executor.update(bookings).set(set).where(eq(bookings.id, booking.id)),
    diver: (set: Partial<typeof peopleWithRemoved.$inferInsert>) => (executor: DbExecutor) =>
      executor.update(peopleWithRemoved).set(set).where(eq(peopleWithRemoved.id, person.id)),
  };
  const sign = (executor: typeof db, at: { now?: Date } = { now }) =>
    completeWaiver(executor, issued.key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: clearAnswers,
      emergencyContact: contact,
      ...at,
    });
  const release = async () => {
    const [row] = await db
      .select()
      .from(waiverRecords)
      .where(eq(waiverRecords.id, issued.recordId));
    return row;
  };
  return { ...context, key: issued.key, recordId: issued.recordId, change, sign, release };
}

const signedMeanwhile = {
  status: "completed",
  signedName: "Signed Meanwhile",
  signatureMethod: "typed_consent",
  consentedAt: now,
  signedAt: now,
  completedAt: now,
  signedVia: "thread",
} as const;

describe("a signature that loses a race", () => {
  it.each([
    ["the diver was erased", "diver", { anonymizedAt: now, deletedAt: now }, "unavailable"],
    ["the desk held the seat", "seat", { identityUnconfirmedAt: now }, "identity_unconfirmed"],
    ["the release was replaced", "release", { supersededAt: now }, "unavailable"],
  ] as const)("is refused when %s before the locks", async (_why, row, set, reason) => {
    const { db, change, sign, release, key } = await openSeat();
    const arrive = change[row](set);
    expect(await sign(withRacingStatement(db, LOCK, arrive))).toEqual({ ok: false, reason });
    expect(await release()).toMatchObject({ status: "pending", signedName: null });
    expect(
      await recordWaiverDraft(withRacingStatement(db, LOCK, arrive), key, {
        ...draft,
        signerName: "N",
      }),
    ).toBe(false);
  });

  it("is refused when the seat went to somebody else before the locks", async () => {
    const { db, shop, change, sign, release } = await openSeat();
    const other = await insertPerson(db, shop.id, { fullName: "Somebody Else" });
    const racing = withRacingStatement(db, LOCK, change.seat({ personId: other.id }));
    expect(await sign(racing)).toEqual({ ok: false, reason: "unavailable" });
    expect(await release()).toMatchObject({ status: "pending" });
  });

  it("saves no draft when the seat is held before the locks", async () => {
    const { db, key, change } = await openSeat();
    const racing = withRacingStatement(db, LOCK, change.seat({ identityUnconfirmedAt: now }));
    expect(await recordWaiverDraft(racing, key, { ...draft, signerName: "Nora" })).toBe(false);
    expect(await db.select().from(waiverDrafts)).toEqual([]);
  });

  it("is refused when the release is replaced after the locks", async () => {
    const { db, change, sign } = await openSeat();
    const racing = withRacingStatement(db, SEAT_READ, change.release({ supersededAt: now }), 2);
    expect(await sign(racing)).toEqual({ ok: false, reason: "unavailable" });
  });

  it.each([
    ["given", { now }],
    ["read off the clock", {}],
  ])("reports the signature already there, the instant %s", async (_which, at) => {
    const { db, change, sign, release } = await openSeat();
    const racing = withRacingStatement(db, SEAT_READ, change.release(signedMeanwhile), 3);
    expect(await sign(racing, at)).toEqual({
      ok: true,
      status: "completed",
      idempotent: true,
    });
    expect((await release())?.signedName).toBe("Signed Meanwhile");
  });

  it.each([
    [signedMeanwhile, { ok: true, status: "completed", idempotent: true }],
    [
      { ...signedMeanwhile, status: "medical_review", medicalReviewRequired: true },
      { ok: true, status: "medical_review", idempotent: true },
    ],
    [
      { ...signedMeanwhile, supersededAt: now },
      { ok: false, reason: "unavailable" },
    ],
  ] as const)("never overwrites what landed as it was written", async (landed, outcome) => {
    const { db, change, sign, release } = await openSeat();
    const racing = withRacingStatement(db, RECORD_WRITE, change.release(landed));
    expect(await sign(racing)).toEqual(outcome);
    expect(await release()).toMatchObject(landed);
  });

  it("is refused on a link spent as it was written", async () => {
    const { db, shop, person } = await waiverContext();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, personId: person.id, now });
    if (!issued.ok) throw new Error(`release refused: ${issued.reason}`);
    const racing = withRacingStatement(db, /^update "capabilities"/, (executor) =>
      executor
        .update(capabilities)
        .set({ usedAt: now })
        .where(eq(capabilities.waiverRecordId, issued.recordId)),
    );
    expect(
      await completeWaiver(racing, issued.key, {
        signerName: person.fullName,
        agreed: true,
        medicalAnswers: clearAnswers,
        now,
      }),
    ).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("the emergency contact beside a release", () => {
  async function contactOf(db: DbExecutor, personId: string) {
    const [row] = await db
      .select({
        name: peopleWithRemoved.emergencyContactName,
        phone: peopleWithRemoved.emergencyContactPhone,
      })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, personId));
    return row;
  }

  it("is kept from a seat's draft", async () => {
    const { db, person, key } = await openSeat();
    expect(await recordWaiverDraft(db, key, { ...draft, emergencyContact: contact })).toBe(true);
    expect((await contactOf(db, person.id))?.name).toBe(contact.name);
  });

  it("is not written from a draft whose release was signed as it was saved", async () => {
    const { db, person, key, change } = await openSeat();
    const before = await contactOf(db, person.id);
    const racing = withRacingStatement(db, RECORD_WRITE, change.release(signedMeanwhile));
    expect(await recordWaiverDraft(racing, key, { ...draft, emergencyContact: contact })).toBe(
      false,
    );
    expect(await contactOf(db, person.id)).toEqual(before);
    expect(await db.select().from(waiverDrafts)).toEqual([]);
  });

  it("never lands on the matched diver once the desk holds the seat", async () => {
    const { db, person, change, sign } = await openSeat();
    const before = await contactOf(db, person.id);
    const racing = withRacingStatement(
      db,
      RECORD_WRITE,
      change.seat({ identityUnconfirmedAt: now }),
      2,
    );
    expect(await sign(racing)).toMatchObject({ ok: true });
    expect(await contactOf(db, person.id)).toEqual(before);
  });

  it("takes a person's contact only as a pair", async () => {
    const { db, shop, person } = await waiverContext();
    const before = await contactOf(db, person.id);
    const save = (input: { name?: string; phone?: string }) =>
      recordPersonEmergencyContact(db, { shopId: shop.id, personId: person.id, ...input });
    expect(await save({ name: contact.name })).toBe(false);
    expect(await contactOf(db, person.id)).toEqual(before);
    expect(await save(contact)).toBe(true);
  });
});

describe("a door that opens nothing", () => {
  it("closes an unsigned release link once the shop's terms change", async () => {
    const { db, shop, person, template } = await waiverContext();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, personId: person.id, now });
    if (!issued.ok || issued.key.kind !== "release") throw new Error("expected a release link");
    const { token } = issued.key;
    expect(await waiverLinkDoor(db, token, { now })).toMatchObject({ door: "release" });
    await db.insert(waiverTemplates).values({
      shopId: shop.id,
      title: template.title,
      body: "New terms",
      version: template.version + 1,
      materialGeneration: template.materialGeneration + 1,
    });
    expect(await waiverLinkDoor(db, token, { now })).toBeNull();
  });

  it("names no shop for an empty counter code, and asks no guardian of a release that is gone", async () => {
    const { db, shop, booking } = await waiverContext();
    expect(await closedCounterCode(db, "", now)).toBeNull();
    const { token } = await issueCounterLink(db, { shopId: shop.id, bookingId: booking.id, now });
    const door = await waiverLinkDoor(db, token, { now });
    if (!door) throw new Error("counter link opened nothing");
    expect(
      await doorNeedsDeskGuardian(db, { ...door.key, recordId: crypto.randomUUID() }, now),
    ).toBe(false);
  });

  it("offers the doctor's page only when an answer sends the diver to a physician", async () => {
    const { db, shop, booking, person, key, change } = await openSeat();
    await completeWaiver(db, key, {
      signerName: person.fullName,
      agreed: true,
      medicalAnswers: medicalReferralAnswers,
      now,
    });
    const awaits = () =>
      threadWaiverAwaitsPhysician(db, { shopId: shop.id, bookingId: booking.id });
    expect(await awaits()).toBe(true);
    const responses = Object.fromEntries(
      Object.entries(medicalReferralAnswers.responses).filter(([id]) => id !== "q5"),
    );
    await change.release({ medicalAnswers: { ...medicalReferralAnswers, responses } })(db);
    expect(await awaits()).toBe(false);
  });
});
