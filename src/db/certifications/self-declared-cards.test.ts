import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createCard, deleteCard, reviewCard } from "@/db/boarding/readiness";
import { cards } from "@/db/schema";
import { calculateReadiness, isUnsightedSelfDeclaration } from "@/lib/boarding/readiness";
import { decideTripAdmission } from "@/lib/bookings/trip-admission";
import { asNitroxCard } from "@/lib/certifications/card-ledger";
import { nowDate } from "@/lib/time/clock";
import { chosenLevel, levelShort } from "@/test/admission-refusals";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";
import { aTripRequirement } from "@/test/trip-requirement";
import { recordSelfDeclaredCards } from "./self-declared-cards";
import { bornAtCounter, liveCards } from "./self-declared-cards.test-support";

/**
 * The writer behind both public "tell me when something comes up" join forms
 * (FU-20260813). Its whole job is to record a level a **stranger typed about
 * themselves** in a way that can never be mistaken for evidence, on a path
 * anybody on the internet can post to.
 */

async function joiner(name = "Nora Quinn", email = "nora@example.com") {
  const { db, shop } = ctx;
  const { person } = await bornAtCounter(db, shop.id, name, email);
  return { db, shop, person };
}

const ctx = fileScopedShopContext();

describe("recordSelfDeclaredCards", () => {
  it("records a declared level as a pending, self-declared card with no card number", async () => {
    const { db, shop, person } = await joiner();

    const outcome = await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "advanced_open_water",
      nitrox: true,
    });

    expect(outcome).toEqual({
      level: "recorded",
      noCertification: "not_said",
      nitrox: "recorded",
    });
    const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    expect(card?.level).toBe("advanced_open_water");
    expect(card?.status).toBe("pending");
    expect(card?.selfDeclaredAt).not.toBeNull();
    // A card number is absent rather than faked — "PENDING" in this column gets
    // read as a card number eventually.
    expect(card?.identifier).toBeNull();
    // Not `importedAt`: a CSV a shop uploaded is a different and more
    // trustworthy thing than a stranger's typing, and the two must stay apart.
    expect(card?.importedAt).toBeNull();

    const [nitrox] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
    expect(nitrox?.status).toBe("pending");
    expect(nitrox?.identifier).toBeNull();
    expect(nitrox?.selfDeclaredAt).not.toBeNull();
  });

  /**
   * **The card fields, and the three ways they must not hurt anybody**.
   *
   * They are evidence for a staffer to pre-check before the dive date, and
   * nothing else: the row stays `pending` and stamped, `decideTripAdmission`
   * still decides on the rung, and `reviewCard` still refuses the
   * one-tap promote until somebody types what is on the card in their hand.
   */
  describe("the agency and card number a diver typed beside their level", () => {
    it("writes both onto the row the level lands on, still as a claim", async () => {
      const { db, shop, person } = await joiner();

      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "rescue",
        agency: "padi",
        identifier: "PA-118824",
      });

      const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(card?.agency).toBe("padi");
      expect(card?.declaredIdentifier).toBe("PA-118824");
      // **Never `identifier`.** That column is what the shop holds and it is a
      // key; the two must stay tellable apart on every surface that reads them.
      expect(card?.identifier).toBeNull();
      expect(card?.status).toBe("pending");
      expect(card?.selfDeclaredAt).not.toBeNull();
      expect(isUnsightedSelfDeclaration(card ?? { status: "pending" })).toBe(true);
    });

    it("keeps a number without an agency, filed under the enum's honest 'unstated'", async () => {
      const { db, shop, person } = await joiner();

      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
        identifier: "OW-4242",
      });

      const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(card?.declaredIdentifier).toBe("OW-4242");
      // Never an invented agency — that is the laundering the stamp exists
      // against — and `other` is what the column already stores for "not said".
      expect(card?.agency).toBe("other");
    });

    it("updates the diver's own earlier claim in place, number and all", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
      });

      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "rescue",
        agency: "ssi",
        identifier: "SSI-77",
      });

      const cards = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(cards).toHaveLength(1);
      expect(cards[0]?.level).toBe("rescue");
      expect(cards[0]?.declaredIdentifier).toBe("SSI-77");
    });

    /**
     * **The number a diver types can never collide with a card the shop holds**,
     * because it is not in the unique index and never was.
     *
     * Writing it into `identifier` would have made this exact submission raise
     * 23505 inside the booking transaction — failing the sale, and answering
     * "is this number on file at this shop?" for anybody who typed one and
     * watched. Dropping the number on a collision only moved the tell: an
     * unsighted claim carrying a number reads as `certification_pending` and one
     * without reads as `certification_self_declared`, so the difference renders
     * in words on the prober's own readiness page.
     */
    it("records a number another diver's real card already holds, touching neither", async () => {
      const { db, shop, person } = await joiner();
      const { person: other } = await bornAtCounter(
        db,
        shop.id,
        "Marina Sol",
        "marina@example.com",
      );
      await createCard(db, {
        kind: "level",
        shopId: shop.id,
        personId: other.id,
        agency: "padi",
        level: "rescue",
        identifier: "PA-999",
      });

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "rescue",
        agency: "padi",
        // Same number, same agency, differing only by case — which is what the
        // index treats as one physical card.
        identifier: "pa-999",
      });

      expect(outcome.level).toBe("recorded");
      const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(card?.declaredIdentifier).toBe("pa-999");
      expect(card?.identifier).toBeNull();
      // The other diver's card is untouched: not re-levelled, not re-numbered,
      // not stamped. That is the whole point of the separate column.
      const [theirs] = (await liveCards(db, shop.id)).filter((row) => row.personId === other.id);
      expect(theirs?.identifier).toBe("PA-999");
      expect(theirs?.level).toBe("rescue");
      expect(theirs?.selfDeclaredAt).toBeNull();
    });

    /**
     * The half of the collision fix that a reader would otherwise have to infer.
     * A claim carrying a number must read *exactly* like one that carries none —
     * `certification_self_declared`, which is what keeps `/ready`'s card-entry
     * form on screen. Anything else lets a stranger who types a number into a
     * diver's booking take away that diver's only way to send their real card.
     */
    it("still reads as the diver's own word, so their card-entry form survives", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "rescue",
        agency: "padi",
        identifier: "PA-4242",
      });

      const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      if (!card) throw new Error("no card written");
      const blockers = calculateReadiness({
        participantType: "diver",
        timezone: "UTC",
        requirement: aTripRequirement({
          requiresWaiver: false,
          minimumCertificationLevel: "rescue",
          requiredSpecialties: [],
        }),
        waiver: null,
        certifications: [card],
      }).blockers;
      expect(blockers).toContainEqual(
        expect.objectContaining({ code: "certification_self_declared" }),
      );
      expect(blockers).not.toContainEqual(
        expect.objectContaining({ code: "certification_pending" }),
      );
    });

    it("never lets a declared number promote the row on its own", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "instructor",
        agency: "padi",
        identifier: "PA-1234",
      });

      const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      if (!card) throw new Error("no card written");
      const promoted = await reviewCard(db, {
        kind: "level",
        reviewedByPersonId: await cardReviewerId(db, shop.id),
        shopId: shop.id,
        certificationId: card.id,
        status: "verified",
      });
      expect(promoted).toEqual({ ok: false, reason: "card_sighting_required" });
    });
  });

  it("records nothing when the joiner skipped both questions", async () => {
    const { db, shop, person } = await joiner();

    const outcome = await recordSelfDeclaredCards(db, { shopId: shop.id, personId: person.id });

    expect(outcome).toEqual({
      level: "not_said",
      noCertification: "not_said",
      nitrox: "not_said",
    });
    expect((await liveCards(db, shop.id)).filter((row) => row.personId === person.id)).toEqual([]);
  });

  it("treats an unticked nitrox box as silence, not as 'I am not nitrox certified'", async () => {
    const { db, shop, person } = await joiner();
    await createCard(db, {
      kind: "nitrox",
      shopId: shop.id,
      personId: person.id,
      agency: "padi",
      identifier: "NX-7781",
    });

    const outcome = await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      nitrox: false,
    });

    expect(outcome.nitrox).toBe("not_said");
    const rows = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.identifier).toBe("NX-7781");
  });

  it("updates a repeat joiner's own earlier declaration rather than stacking rows", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "open_water",
    });

    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "rescue",
    });

    const mine = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.level).toBe("rescue");
  });
});

describe("self-declared cards and the booking gate", () => {
  /**
   * **H-20260803-booking-time-trip-admission/H-20260820-shophasadjudicated-src-lib-trip.** Not the
   * opposite rule — that a claim lifts nothing and clears nothing at booking.
   * The product owner's call is that before a trip an attested card is taken at
   * its word, and the sighting is required at *boarding* instead
   * (`certificationBlocker` still clears on `verified` alone, and
   * `readiness.test.ts` holds that line).
   *
   * The self-attestation the old rule guarded against is real and is now
   * accepted with open eyes: a diver who wants past this gate can type a
   * different rung. It was never the gate that keeps them off the boat.
   */
  it("a self-declared level is believed, even beside a lower card the shop verified", async () => {
    const { db, shop, person } = await joiner();
    const verified = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: person.id,
      agency: "padi",
      level: "open_water",
      identifier: "OW-5555",
    });
    if (!verified) throw new Error("setup: card not created");
    await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: verified.id,
      status: "verified",
    });
    // Forced past the anti-displacement rule, because the gate has to hold even
    // if a row like this reaches it some other way.
    await insertCard(
      db,
      { shopId: shop.id, personId: person.id },
      {
        kind: "level",
        agency: "other",
        level: "instructor",
        identifier: null,
        status: "pending",
        selfDeclaredAt: new Date("2026-08-14T00:00:00Z"),
      },
    );

    const evidence = {
      certifications: (await liveCards(db, shop.id)).filter((row) => row.personId === person.id),
      specialtyCertifications: [],
      nitroxCertifications: [],
    };

    const decision = decideTripAdmission({
      participantType: "diver",
      requirement: chosenLevel({
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: [],
        requiresNitrox: false,
      }),
      siteRequirement: null,
      evidence,
    });

    // The declared Instructor is the highest rung on the record, so it answers
    // the Advanced gate. What the shop *verified* is Open Water, and that is
    // still the only thing readiness will accept at the dock.
    expect(decision.admitted).toBe(true);
  });

  it("a self-declared nitrox tick clears the sale on a nitrox-gated trip", async () => {
    const { db, shop, person } = await joiner();
    const verified = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: person.id,
      agency: "padi",
      level: "rescue",
      identifier: "R-2020",
    });
    if (!verified) throw new Error("setup: card not created");
    await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: verified.id,
      status: "verified",
    });
    await recordSelfDeclaredCards(db, { shopId: shop.id, personId: person.id, nitrox: true });

    const decision = decideTripAdmission({
      participantType: "diver",
      requirement: chosenLevel({
        minimumCertificationLevel: null,
        requiredSpecialties: [],
        requiresNitrox: true,
      }),
      siteRequirement: null,
      evidence: {
        certifications: (await liveCards(db, shop.id)).filter((row) => row.personId === person.id),
        specialtyCertifications: [],
        nitroxCertifications: await db
          .select()
          .from(cards)
          .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)))
          .then((rows) => rows.map(asNitroxCard)),
      },
    });

    // The seat is sellable; the fill is not. `verifiedNitroxPersonIds` and the
    // manifest still read a sighted card, so this diver cannot be given enriched
    // air on the strength of a tick.
    expect(decision.admitted).toBe(true);
  });

  it("refuses a diver whose own claim puts them below the trip's rung", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "open_water",
    });

    const decision = decideTripAdmission({
      participantType: "diver",
      requirement: chosenLevel({
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: [],
        requiresNitrox: false,
      }),
      siteRequirement: null,
      evidence: {
        certifications: (await liveCards(db, shop.id)).filter((row) => row.personId === person.id),
        specialtyCertifications: [],
        nitroxCertifications: [],
      },
    });

    expect(decision.admitted).toBe(false);
    if (decision.admitted) return;
    expect(decision.refusal).toEqual([levelShort("advanced_open_water", "open_water")]);
  });

  it("still admits a diver who has said nothing at all — H-20260724-certification-levels-agency-rules's fail-open promise", async () => {
    const { db, shop, person } = await joiner();

    const decision = decideTripAdmission({
      participantType: "diver",
      requirement: chosenLevel({
        minimumCertificationLevel: "advanced_open_water",
        requiredSpecialties: [],
        requiresNitrox: false,
      }),
      siteRequirement: null,
      evidence: {
        certifications: (await liveCards(db, shop.id)).filter((row) => row.personId === person.id),
        specialtyCertifications: [],
        nitroxCertifications: [],
      },
    });

    // Zero rows is the fail-open case and it did not move: every genuinely new
    // customer still books. Believing a claim only ever judges a diver who
    // volunteered something.
    expect(decision.admitted).toBe(true);
  });
});

describe("reviewCard on a self-declared card", () => {
  it("refuses the one tap every other pending card gets", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "open_water",
    });
    const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    if (!card) throw new Error("setup: declaration not recorded");

    const outcome = await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
    });

    expect(outcome).toEqual({ ok: false, reason: "card_sighting_required" });
    const [after] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    expect(after?.status).toBe("pending");
  });

  it("certifies once the staffer enters the card in front of them, and records it", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "open_water",
    });
    const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    if (!card) throw new Error("setup: declaration not recorded");

    const outcome = await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
      sighting: { agency: "padi", identifier: " OW-4242 ", level: "open_water" },
    });

    expect(outcome.ok).toBe(true);
    const [after] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    expect(after?.status).toBe("verified");
    expect(after?.agency).toBe("padi");
    expect(after?.identifier).toBe("OW-4242");
    // Provenance is history and stays — but it no longer reads as a bare claim,
    // because the row is `verified` now.
    expect(after?.selfDeclaredAt).not.toBeNull();
  });

  /**
   * **A sighting must not promote the level the diver typed.**
   *
   * Overstating is the likely wrong claim, not the exotic one. The sighting
   * used to write only the agency and number, so a staffer transcribing a
   * genuine Open Water card onto a row claiming "instructor" verified the
   * Instructor rung — the one field on that card nobody had looked at.
   */
  it("writes the level the staffer read off the card, not the one the diver claimed", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "instructor",
    });
    const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    if (!card) throw new Error("setup: declaration not recorded");

    const outcome = await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
      sighting: { agency: "padi", identifier: "OW-3131", level: "open_water" },
    });

    expect(outcome.ok).toBe(true);
    const [after] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    expect(after?.level).toBe("open_water");
    expect(after?.status).toBe("verified");
  });

  /**
   * `CardSightingForm` tells staff the right answer to a bad claim is often to
   * delete it, so the replayed POST is a real shape and not a hypothetical: the
   * form is still on the previous render of the page. Both sibling review paths
   * carry this clause and cite the earlier `security-reviewer` finding that put
   * it there; this one did not.
   */
  it("refuses to re-verify a card that has since been deleted", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "instructor",
    });
    const [card] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    if (!card) throw new Error("setup: declaration not recorded");
    const off = { shopId: shop.id, certificationId: card.id, deletedByPersonId: person.id };
    expect(await deleteCard(db, { ...off, kind: "level" })).toBe(true);
    const outcome = await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
      sighting: { agency: "padi", identifier: "OW-7777", level: "open_water" },
    });

    expect(outcome).toEqual({ ok: false, reason: "not_found" });
    const [row] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.id, card.id)));
    expect(row?.deletedAt).not.toBeNull();
    expect(row?.status).toBe("pending");
  });

  it("never lets a sighting rewrite the number on a card a staffer captured", async () => {
    const { db, shop, person } = await joiner();
    const card = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: person.id,
      agency: "ssi",
      level: "open_water",
      identifier: "SSI-4001",
    });
    if (!card) throw new Error("setup: card not created");

    await reviewCard(db, {
      kind: "level",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
      sighting: { agency: "padi", identifier: "SOMETHING-ELSE", level: "instructor" },
    });

    const [after] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    expect(after?.agency).toBe("ssi");
    expect(after?.identifier).toBe("SSI-4001");
    // And not the level either, now that a sighting carries one: a staffer's
    // own capture is not a row a later "sighting" may re-grade.
    expect(after?.level).toBe("open_water");
  });
});

/**
 * The identifier constraint (now `cards_identifier_present_unless_unsighted`) was credited, in
 * three comments and the ADR, with keeping a numberless row out of `verified`.
 * It read `identifier is not null`, and `''` satisfies that — so the claim was
 * true of NULL and held up by the application alone for the empty string.
 */
describe("the card-number constraint", () => {
  /**
   * The regression the tightening itself introduced for one afternoon, caught by
   * a `dive-domain-expert` and a `security-reviewer` pass independently.
   *
   * A CHECK passes when its expression is TRUE **or NULL**, and
   * `length(btrim(NULL)) > 0` is NULL — so a predicate written as
   * `length(...) > 0 or (…)` evaluated to `NULL OR FALSE` = NULL on a numberless
   * `verified` row and *accepted* it, which is weaker than the
   * `identifier is not null or (…)` it was supposed to be tightening. Both
   * conjuncts are load-bearing; this test is the one that says so.
   */
  it("refuses a null card number on a verified row — a CHECK is satisfied by NULL", async () => {
    const { db, shop, person } = await joiner();

    await expect(
      db.insert(cards).values({
        reviewedAt: nowDate(),
        reviewedByPersonId: person.id,
        kind: "level",
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        level: "instructor",
        identifier: null,
        status: "verified",
      }),
    ).rejects.toThrow();
  });

  it("refuses a null card number on a verified nitrox row too", async () => {
    const { db, shop, person } = await joiner();

    await expect(
      db.insert(cards).values({
        reviewedAt: nowDate(),
        reviewedByPersonId: person.id,
        kind: "nitrox",
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        identifier: null,
        status: "verified",
      }),
    ).rejects.toThrow();
  });

  it("refuses a null card number on a self-declared row the moment it is verified", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "instructor",
    });
    // This diver's row specifically — `liveCards` is shop-wide and the seeded
    // shop's own divers hold real numbered cards, whose promotion is legal.
    const [claim] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
    if (!claim) throw new Error("self-declaration wrote no card");

    await expect(
      db
        .update(cards)
        .set({
          reviewedAt: sql`coalesce(reviewed_at, now())`,
          reviewedByPersonId: sql`coalesce(reviewed_by_person_id, person_id)`,
          status: "verified",
        })
        .where(and(eq(cards.kind, "level"), eq(cards.id, claim.id))),
    ).rejects.toThrow();
  });

  it("refuses a blank card number on a verified row, not merely a null one", async () => {
    const { db, shop, person } = await joiner();

    await expect(
      db.insert(cards).values({
        reviewedAt: nowDate(),
        reviewedByPersonId: person.id,
        kind: "level",
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        level: "open_water",
        identifier: "   ",
        status: "verified",
      }),
    ).rejects.toThrow();
  });

  it("refuses whitespace that is not a space", async () => {
    const { db, shop, person } = await joiner();

    await expect(
      db.insert(cards).values({
        reviewedAt: nowDate(),
        reviewedByPersonId: person.id,
        kind: "level",
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        level: "open_water",
        identifier: "\t\n",
        status: "verified",
      }),
    ).rejects.toThrow();
  });

  it("still lets a self-declared row carry no number at all", async () => {
    const { db, shop, person } = await joiner();

    await expect(
      db.insert(cards).values({
        kind: "level",
        shopId: shop.id,
        personId: person.id,
        agency: "other",
        level: "open_water",
        identifier: null,
        status: "pending",
        selfDeclaredAt: nowDate(),
      }),
    ).resolves.toBeDefined();
  });
});
