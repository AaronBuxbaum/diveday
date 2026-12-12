import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getRentalFit, recordRentalFit } from "@/db/gear/rental-fit";
import { createPerson } from "@/db/people/people";
import { cards, peopleWithRemoved, waiverDeliveries, waiverRecords } from "@/db/schema/index";
import { completeWaiver, getWaiverForToken, issueWaiverRequest } from "@/db/waivers/waivers";
import { rentalFitSizeText as fitSize } from "@/lib/gear/rental-fit-text";
import { nowDate } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { deliverSelfRegistrationWaiver, registerDiverAtShop } from "./self-registration";

const now = new Date("2026-07-18T12:00:00.000Z");
const clearAnswers = emptyMedicalAnswers(RSTC_QUESTIONNAIRE);
const referralAnswers = {
  ...clearAnswers,
  responses: { ...clearAnswers.responses, q3: true },
};

const walkIn = (overrides: Partial<Parameters<typeof registerDiverAtShop>[1]> = {}) => ({
  fullName: "Ines Oyelaran",
  email: `ines-${randomUUID()}@example.com`,
  now,
  ...overrides,
});

/**
 * **The counter's QR**.
 *
 * The property everything else here serves: a visitor learns nothing about
 * anyone. The write matches a returning diver by email — right, and the reason
 * this could have become a person-enumeration oracle — so the tests that matter
 * most are the ones proving the *outcome* is the same either way.
 */
// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("self-registration", () => {
  it("creates the person, marks where the record came from, and sends their release", async () => {
    const { db, shop } = ctx;
    const email = `ines-${randomUUID()}@example.com`;
    const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
    // The action runs this in `after()`, off the request path — the send is
    // what a new diver and a returning one would otherwise be timed apart by.
    await deliverSelfRegistrationWaiver(db, { shopId: shop.id, personId, now });

    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, personId));
    expect(person).toMatchObject({ fullName: "Ines Oyelaran", email, origin: "self_registration" });

    // The ordinary person-scoped release, on the ordinary path.
    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(and(eq(waiverRecords.personId, personId), isNull(waiverRecords.bookingId)));
    expect(record).toMatchObject({ status: "pending", shopId: shop.id });
  });

  /**
   * **A phone is enough to get the release**. The form asks for
   * an email *or* a phone and promises the release either way; before this the
   * send always took the email channel and a phone-only diver got nothing.
   */
  describe("which channel the release goes out on", () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    const sentTo = async (
      db: Awaited<ReturnType<typeof seededShopContext>>["db"],
      personId: string,
    ) =>
      db
        .select({ channel: waiverDeliveries.channel, status: waiverDeliveries.status })
        .from(waiverDeliveries)
        .innerJoin(waiverRecords, eq(waiverRecords.id, waiverDeliveries.waiverRecordId))
        .where(eq(waiverRecords.personId, personId));

    it("texts the link to a diver who gave only a phone", async () => {
      vi.stubEnv("APP_HOST", "https://diveday.example");
      const { db, shop } = ctx;
      const { personId } = await registerDiverAtShop(db, {
        shopId: shop.id,
        ...walkIn({ email: null, phone: "+13055550188" }),
      });
      const sms = { send: vi.fn().mockResolvedValue({ status: "sent", providerMessageId: "sns" }) };
      await deliverSelfRegistrationWaiver(db, {
        shopId: shop.id,
        personId,
        now,
        textProviders: { whatsapp: null, sms },
      });

      expect(sms.send).toHaveBeenCalledOnce();
      expect(sms.send.mock.calls[0]?.[0]?.body ?? "").toContain("https://diveday.example/waivers/");
      expect(await sentTo(db, personId)).toEqual([{ channel: "sms", status: "sent" }]);
    });

    it("keeps email for a diver who gave both, and texts nothing", async () => {
      vi.stubEnv("APP_HOST", "https://diveday.example");
      const { db, shop } = ctx;
      const { personId } = await registerDiverAtShop(db, {
        shopId: shop.id,
        ...walkIn({ phone: "+13055550189" }),
      });
      const sms = { send: vi.fn() };
      await deliverSelfRegistrationWaiver(db, {
        shopId: shop.id,
        personId,
        now,
        textProviders: { whatsapp: null, sms },
      });

      expect(sms.send).not.toHaveBeenCalled();
      expect((await sentTo(db, personId)).map((row) => row.channel)).toEqual(["email"]);
    });
  });

  it("files the certification as the diver's own word, never as evidence", async () => {
    const { db, shop } = ctx;
    const { personId } = await registerDiverAtShop(db, {
      shopId: shop.id,
      ...walkIn(),
      certification: { agency: "padi", level: "advanced_open_water", identifier: "PADI-99887" },
    });
    const [card] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, personId)));
    expect(card).toMatchObject({
      agency: "padi",
      level: "advanced_open_water",
      // The stamp `reviewCertification` reads before it will promote a row: a
      // number typed on a phone must never inherit the one-tap "Mark
      // certified" a colleague's transcription gets.
      selfDeclaredAt: now,
      status: "pending",
      // The number the diver typed goes to `declared_identifier`. `identifier`
      // is a *key*: a claim carrying one collides on the unique index, answers
      // "is this number on file here?" to anyone who watches, and — through
      // `heldForReview` — withdraws the card-entry form from the real diver.
      identifier: null,
      declaredIdentifier: "PADI-99887",
    });
  });

  it("keeps the sizes the diver gave, and claims nothing about what they rent", async () => {
    const { db, shop } = ctx;
    const { personId } = await registerDiverAtShop(db, {
      shopId: shop.id,
      ...walkIn(),
      fit: {
        wetsuitSize: fitSize.parse("M"),
        bootSize: fitSize.parse("9"),
        finSize: fitSize.parse("L"),
      },
    });
    const fit = await getRentalFit(db, shop.id, personId);
    expect(fit).toMatchObject({ wetsuitSize: "M", bootSize: "9", finSize: "L", rentsBcd: false });
  });

  it("reuses the person on a second submission, and never splits their history", async () => {
    const { db, shop } = ctx;
    const email = `ines-${randomUUID()}@example.com`;
    const first = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
    const second = await registerDiverAtShop(db, {
      shopId: shop.id,
      ...walkIn({ email, now: new Date(now.getTime() + 86_400_000) }),
    });
    expect(second.personId).toBe(first.personId);
    const rows = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.email, email)));
    expect(rows).toHaveLength(1);
  });

  it("leaves the original mark alone when a returning diver registers again", async () => {
    // The mark means "this record came from the diver", not "this diver was
    // here recently" — so a second visit must not rewrite it.
    const { db, shop } = ctx;
    const email = `ines-${randomUUID()}@example.com`;
    const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
    const [before] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, personId));
    await registerDiverAtShop(db, {
      shopId: shop.id,
      ...walkIn({ email, now: new Date(now.getTime() + 86_400_000) }),
    });
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, personId));
    expect(person.origin).toBe("self_registration");
    expect(person.createdAt).toEqual(before.createdAt);
  });

  it("never gives a person the shop typed in the diver's own mark, even if they register later", async () => {
    // Adversarial: anyone holding an address can submit the public form with it.
    // The mark must not let them relabel a record staff created as their own.
    const { db, shop } = ctx;
    const email = `typed-${randomUUID()}@example.com`;
    const typed = await createPerson(db, {
      shopId: shop.id,
      fullName: "Ines Oyelaran",
      email,
      phone: null,
      origin: "counter",
    });
    const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
    expect(personId).toBe(typed.id);
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, personId));
    expect(person.origin).toBe("counter");
  });

  it("mints no second link for a diver whose release still stands — sign-once holds", async () => {
    const { db, shop } = ctx;
    const email = `ines-${randomUUID()}@example.com`;
    const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
    await deliverSelfRegistrationWaiver(db, { shopId: shop.id, personId, now });

    // Sign the release the registration issued.
    const issued = await issueWaiverRequest(db, { shopId: shop.id, personId, now });
    const token = issued.ok
      ? issued.key
      : (() => {
          throw new Error("expected the registration's own pending link to be reusable");
        })();
    await completeWaiver(db, token, {
      signerName: "Ines Oyelaran",
      agreed: true,
      medicalAnswers: clearAnswers,
      now,
    });

    const again = new Date(now.getTime() + 3_600_000);
    await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email, now: again }) });
    await deliverSelfRegistrationWaiver(db, { shopId: shop.id, personId, now: again });
    const records = await db
      .select()
      .from(waiverRecords)
      .where(and(eq(waiverRecords.personId, personId), isNull(waiverRecords.bookingId)));
    // One record, completed. A second registration did not mint another.
    expect(records).toHaveLength(1);
    expect(records[0].status).toBe("completed");
  });

  it("registers a phone-only walk-in as their own record, matching nobody", async () => {
    const { db, shop } = ctx;
    const first = await registerDiverAtShop(db, {
      shopId: shop.id,
      fullName: "Phone Only",
      email: null,
      phone: "+13055550111",
      now,
    });
    const second = await registerDiverAtShop(db, {
      shopId: shop.id,
      fullName: "Phone Only",
      email: null,
      phone: "+13055550111",
      now,
    });
    // Two rows, honestly: there is nothing to match on, and inventing a
    // synthetic address to match by would put a fake, mailable-looking value
    // in front of the shop.
    expect(second.personId).not.toBe(first.personId);
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, first.personId));
    expect(person).toMatchObject({
      email: null,
      phone: "+13055550111",
      origin: "self_registration",
    });
  });

  it("never reaches another shop's diver with a matching address", async () => {
    const { db, shop } = ctx;
    const email = `ines-${randomUUID()}@example.com`;
    const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, personId));
    expect(person.shopId).toBe(shop.id);
  });

  it("still blocks a referred diver at the boat, and says nothing publicly", async () => {
    // The medical hard block is untouched by this door: the answers arrive
    // through the ordinary waiver flow, and the block is the shop's to see.
    // `registerDiverAtShop` returns the same shape whatever the answers were.
    const { db, shop } = ctx;
    const email = `ines-${randomUUID()}@example.com`;
    const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
    await deliverSelfRegistrationWaiver(db, { shopId: shop.id, personId, now });
    const issued = await issueWaiverRequest(db, { shopId: shop.id, personId, now });
    if (!issued.ok) throw new Error("expected the registration's own pending link");
    await completeWaiver(db, issued.key, {
      signerName: "Ines Oyelaran",
      agreed: true,
      medicalAnswers: referralAnswers,
      now,
    });

    const [record] = await db
      .select()
      .from(waiverRecords)
      .where(and(eq(waiverRecords.personId, personId), isNull(waiverRecords.bookingId)));
    expect(record.status).toBe("medical_review");
    // And the token still resolves for the diver themselves, so nothing about
    // the block reaches them as a refusal.
    expect(await getWaiverForToken(db, issued.key, now)).not.toEqual({ state: "unavailable" });
  });

  it("survives a shop with no waiver template rather than losing the diver", async () => {
    // The person is the thing that had to land: a shop mid-setup with no
    // release yet still gets the walk-in on file.
    const { db, shop } = ctx;
    await db.delete(waiverRecords).where(eq(waiverRecords.shopId, shop.id));
    const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn() });
    await deliverSelfRegistrationWaiver(db, { shopId: shop.id, personId, now });
    const [person] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, personId));
    expect(person).toBeTruthy();
  });

  /**
   * **Matching a returning diver is what makes this form dangerous.** Anyone
   * holding a diver's email address can submit as them, so every write that
   * runs on a *matched* person is a write a stranger controls. These are the
   * two the shop would otherwise find out about at the dock.
   */
  describe("a person the shop already knows", () => {
    it("never overwrites the fit a returning diver already has", async () => {
      const { db, shop } = ctx;
      const email = `ines-${randomUUID()}@example.com`;
      const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
      // What the shop and the diver settled on together: sizes, and the gear
      // the boat packs for them.
      await recordRentalFit(db, {
        shopId: shop.id,
        personId,
        rentsBcd: true,
        rentsRegulator: true,
        rentsWetsuit: true,
        rentsMask: false,
        rentsFins: false,
        rentsWeights: true,
        rentsDiveComputer: false,
        rentsGopro: false,
        rentsDrysuit: false,
        rentsHood: false,
        rentsGloves: false,
        rentsTorch: false,
        rentsSmb: false,
        wetsuitSize: fitSize.parse("L"),
        bootSize: fitSize.parse("11"),
        finSize: fitSize.parse("XL"),
      });

      await registerDiverAtShop(db, {
        shopId: shop.id,
        ...walkIn({ email, now: new Date(now.getTime() + 86_400_000) }),
        fit: {
          wetsuitSize: fitSize.parse("XS"),
          bootSize: fitSize.parse("5"),
          finSize: fitSize.parse("S"),
        },
      });

      // Unchanged — flags included. `recordRentalFit` upserts all seven, so a
      // matched write here would drop this diver's BCD, regulator, wetsuit and
      // weights off the packing list and they would find out at the dock.
      const fit = await getRentalFit(db, shop.id, personId);
      expect(fit).toMatchObject({
        wetsuitSize: "L",
        bootSize: "11",
        finSize: "XL",
        rentsBcd: true,
        rentsRegulator: true,
        rentsWetsuit: true,
        rentsWeights: true,
      });
    });

    it("never displaces the card the shop verified with a claim typed on a phone", async () => {
      const { db, shop } = ctx;
      const email = `ines-${randomUUID()}@example.com`;
      const { personId } = await registerDiverAtShop(db, { shopId: shop.id, ...walkIn({ email }) });
      // The card a staffer sighted, off the physical plastic.
      await db.insert(cards).values({
        reviewedAt: nowDate(),
        reviewedByPersonId: personId,
        kind: "level",
        shopId: shop.id,
        personId,
        agency: "padi",
        level: "open_water",
        identifier: "PADI-11111",
        status: "verified",
      });

      await registerDiverAtShop(db, {
        shopId: shop.id,
        ...walkIn({ email, now: new Date(now.getTime() + 86_400_000) }),
        certification: { agency: "padi", level: "instructor", identifier: "PADI-99999" },
      });

      const cardRows = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "level"), eq(cards.personId, personId)));
      // Nothing was written at all. `decideTripAdmission` reads these rows, so
      // a stranger's "Instructor" claim landing beside a card the shop believes
      // it checked would move the booking gate on somebody else's typing.
      expect(cardRows).toHaveLength(1);
      expect(cardRows[0]).toMatchObject({
        level: "open_water",
        identifier: "PADI-11111",
        status: "verified",
      });
    });
  });
});
