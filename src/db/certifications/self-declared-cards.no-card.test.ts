import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  createCertification,
  createSpecialtyCertification,
  reviewCertification,
} from "@/db/boarding/readiness";
import { createNitroxCertification } from "@/db/gear/nitrox";
import { cards, peopleWithRemoved, shops } from "@/db/schema";
import { decideTripAdmission } from "@/lib/bookings/trip-admission";
import { chosenLevel } from "@/test/admission-refusals";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext } from "@/test/db";
import {
  clearNoCertificationDeclaration,
  listCertificationSummaries,
  recordSelfDeclaredCards,
} from "./self-declared-cards";
import { bornAtCounter, liveCards } from "./self-declared-cards.test-support";

async function joiner(name = "Nora Quinn", email = "nora@example.com") {
  const { db, shop } = ctx;
  const { person } = await bornAtCounter(db, shop.id, name, email);
  return { db, shop, person };
}

const ctx = fileScopedShopContext();

describe("recordSelfDeclaredCards", () => {
  /**
   * **"I'm not certified yet" — the answer that is not a card.**
   *
   * A large share of the people joining these lists at a Florida or Caribbean
   * shop hold none: Discover Scuba and Try Scuba customers, snorkellers, the
   * non-diving half of a couple. Until this answer existed their only honest
   * option was "Rather not say", which reads to staff exactly like a certified
   * regular who skipped the question — so the shop mailed them a certified
   * two-tank charter (ADR 20260814-self-declared-cards).
   */
  describe("a joiner who says they hold no card", () => {
    async function stamp(
      db: Awaited<ReturnType<typeof joiner>>["db"],
      shopId: string,
      personId: string,
    ) {
      const [row] = await db
        .select({ at: peopleWithRemoved.noCertificationDeclaredAt })
        .from(peopleWithRemoved)
        .where(and(eq(peopleWithRemoved.id, personId), eq(peopleWithRemoved.shopId, shopId)));
      return row?.at ?? null;
    }

    /**
     * The assertion this whole design exists for. A Discover Scuba experience
     * is not a certification, and "DSD certification" is the phrase that costs
     * a dive business its credibility with an instructor — but the structural
     * reason is stronger than the words: every row in `cards` asserts
     * that a card exists, and a row asserting the opposite would have to be
     * special-cased by readiness, admission, the CSV export, the incident
     * document and the importer. The one reader that missed it would turn "no
     * card" into a card.
     */
    it("writes a stamp on the person and no certification row at all", async () => {
      const { db, shop, person } = await joiner();

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });

      expect(outcome).toEqual({
        level: "not_said",
        noCertification: "recorded",
        nitrox: "not_said",
      });
      expect(await stamp(db, shop.id, person.id)).not.toBeNull();
      const anyRow = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "level"), eq(cards.personId, person.id)));
      expect(anyRow).toEqual([]);
      const anyNitrox = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
      expect(anyNitrox).toEqual([]);
    });

    it("refuses to record a level and a 'no card at all' from the same submission", async () => {
      const { db, shop, person } = await joiner();

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
        level: "instructor",
        nitrox: true,
      });

      expect(outcome.noCertification).toBe("recorded");
      expect(outcome.level).toBe("not_said");
      expect(outcome.nitrox).toBe("not_said");
      expect(
        await db
          .select()
          .from(cards)
          .where(and(eq(cards.kind, "level"), eq(cards.personId, person.id))),
      ).toEqual([]);
      expect(
        await db
          .select()
          .from(cards)
          .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id))),
      ).toEqual([]);
    });

    /**
     * The anti-displacement rule, widened to every kind of card because the claim
     * here is "there is no card" and *any* card the shop holds refutes it. The
     * forms are unauthenticated: anybody who knows a diver's name and email
     * address reaches that diver's real record.
     */
    it("writes nothing when the shop holds a real level card", async () => {
      const { db, shop, person } = await joiner();
      const card = await createCertification(db, {
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        level: "rescue",
        identifier: "R-3131",
      });
      if (!card) throw new Error("setup: card not created");

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });

      expect(outcome.noCertification).toBe("card_on_file");
      expect(await stamp(db, shop.id, person.id)).toBeNull();
      const mine = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]?.level).toBe("rescue");
    });

    it("writes nothing when the shop holds a specialty card and nothing else", async () => {
      const { db, shop, person } = await joiner();
      await createSpecialtyCertification(db, {
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        specialty: "deep",
        identifier: "DEEP-4004",
      });

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });

      expect(outcome.noCertification).toBe("card_on_file");
      expect(await stamp(db, shop.id, person.id)).toBeNull();
    });

    it("writes nothing when the shop holds a real nitrox card and no level card", async () => {
      const { db, shop, person } = await joiner();
      await createNitroxCertification(db, {
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        identifier: "NX-808",
      });

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });

      expect(outcome.noCertification).toBe("card_on_file");
      expect(await stamp(db, shop.id, person.id)).toBeNull();
      const rows = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
      expect(rows[0]?.deletedAt).toBeNull();
    });

    it("writes nothing when the shop has since sighted the card behind an earlier claim", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
      });
      const [claim] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      if (!claim) throw new Error("setup: declaration not recorded");
      const sighted = await reviewCertification(db, {
        reviewedByPersonId: await cardReviewerId(db, shop.id),
        shopId: shop.id,
        certificationId: claim.id,
        status: "verified",
        sighting: { agency: "padi", identifier: "OW-1212", level: "open_water" },
      });
      expect(sighted.ok).toBe(true);

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });

      expect(outcome.noCertification).toBe("card_on_file");
      expect(await stamp(db, shop.id, person.id)).toBeNull();
      const mine = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]?.status).toBe("verified");
    });

    /**
     * A diver who declared "Instructor" and later says "I'm not certified yet"
     * has corrected themselves **downward**, which is the direction that
     * matters. Leaving the higher claim live would let it outlive its own
     * retraction on every panel that reads it.
     */
    it("retracts the joiner's own earlier claims rather than sitting beside them", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "instructor",
        nitrox: true,
      });

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });

      expect(outcome.noCertification).toBe("recorded");
      expect((await liveCards(db, shop.id)).filter((row) => row.personId === person.id)).toEqual(
        [],
      );
      // Archived, not destroyed: the row and its provenance survive for anyone
      // reconstructing what was said and when (ADR 20260719-crud-archive-semantics).
      const archived = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "level"), eq(cards.personId, person.id)));
      expect(archived).toHaveLength(1);
      expect(archived[0]?.deletedAt).not.toBeNull();
      expect(archived[0]?.selfDeclaredAt).not.toBeNull();
      const nitrox = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
      expect(nitrox[0]?.deletedAt).not.toBeNull();
    });

    /**
     * The stamp is **ignored, not deleted**, once a card arrives — where a
     * record began is history, exactly as `self_declared_at` is kept after a
     * sighting. The precedence lives in one place, the phrase that renders
     * them, and `listCertificationSummaries` reports both facts raw.
     */
    it("keeps the stamp when a real card later arrives, and the summary reads the card", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });
      const card = await createCertification(db, {
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        level: "open_water",
        identifier: "OW-6161",
      });
      if (!card) throw new Error("setup: card not created");

      // The column keeps it — where a record began is history, and nothing
      // clears it but erasure. The *reader* is where it stops being repeated.
      expect(await stamp(db, shop.id, person.id)).not.toBeNull();
      expect((await listCertificationSummaries(db, shop.id, [person.id])).get(person.id)).toEqual({
        level: "open_water",
        levelSelfDeclared: false,
        noCertificationDeclared: false,
        nitrox: false,
        nitroxSelfDeclared: false,
        nitroxVerified: false,
        verifiedLevel: null,
      });
    });

    /**
     * A claim is not a card, so it does not refute the stamp — but it is the
     * later and more specific statement, so the phrase draws it. Both flags
     * ride out of the reader and `certificationSummaryText` settles which one a
     * staffer sees.
     */
    it("keeps the stamp beside a level the diver later claimed, and the phrase draws the claim", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
      });

      expect((await listCertificationSummaries(db, shop.id, [person.id])).get(person.id)).toEqual({
        level: "open_water",
        levelSelfDeclared: true,
        noCertificationDeclared: true,
        nitrox: false,
        nitroxSelfDeclared: false,
        nitroxVerified: false,
        verifiedLevel: null,
      });
    });

    /**
     * **The reader ignores the stamp on the same test the writer refuses to
     * write against.** A `dive-domain-expert` review found the two disagreeing:
     * the writer was refuted by every kind of card, the reader only by a
     * level — so a diver whose shop holds a verified *nitrox* card and no level
     * card read as "Not certified yet — unverified, Nitrox", warning-toned,
     * and was lifted to the top of the send list. Nobody holds enriched air
     * without a level behind it; that is a sentence no instructor would write.
     */
    it("stops reporting the stamp once the shop holds a nitrox card and no level card", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });
      await createNitroxCertification(db, {
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        identifier: "NX-2020",
      });

      const summary = (await listCertificationSummaries(db, shop.id, [person.id])).get(person.id);

      // The column keeps the answer — provenance is history — and the reader
      // stops repeating it in front of evidence.
      expect(await stamp(db, shop.id, person.id)).not.toBeNull();
      expect(summary?.noCertificationDeclared).toBe(false);
      expect(summary?.nitrox).toBe(true);
      expect(summary?.nitroxSelfDeclared).toBe(false);
    });

    it("stops reporting the stamp once the shop holds a specialty card", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });
      await createSpecialtyCertification(db, {
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        specialty: "deep",
        identifier: "DEEP-7",
      });

      const summary = (await listCertificationSummaries(db, shop.id, [person.id])).get(person.id);

      // A specialty never joins the phrase — it is not a rung — but it is a
      // card, and "this diver has no card at all" is false in front of one.
      expect(summary?.noCertificationDeclared).toBe(false);
    });

    it("keeps reporting the stamp when the only thing beside it is another claim", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });
      // A later join, ticking nitrox only. Nothing here is evidence, so nothing
      // here refutes the earlier answer.
      await recordSelfDeclaredCards(db, { shopId: shop.id, personId: person.id, nitrox: true });

      const summary = (await listCertificationSummaries(db, shop.id, [person.id])).get(person.id);

      expect(summary?.noCertificationDeclared).toBe(true);
      expect(summary?.nitroxSelfDeclared).toBe(true);
    });

    it("never reaches a person at another shop", async () => {
      const { db, shop, person } = await joiner();
      const [rival] = await db
        .insert(shops)
        .values({ name: "Rival Reef", slug: "rival-reef", timezone: "America/New_York" })
        .returning();
      if (!rival) throw new Error("setup: rival shop not created");

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: rival.id,
        personId: person.id,
        noCertification: true,
      });

      expect(outcome.noCertification).toBe("not_said");
      expect(await stamp(db, shop.id, person.id)).toBeNull();
    });

    /**
     * The gate has never read a claim and does not start now. A person with no
     * evidence at all is admitted — absence of evidence is not a refusal — and
     * saying "I'm not certified yet" must not become the one way a diver talks
     * themselves *out* of a seat a staffer could have cleared them for.
     */
    it("does not refuse a booking the shop would otherwise have allowed", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        noCertification: true,
      });

      const decision = decideTripAdmission({
        participantType: "diver",
        requirement: chosenLevel({
          minimumCertificationLevel: "open_water",
          requiredSpecialties: [],
          requiresNitrox: false,
        }),
        siteRequirement: null,
        evidence: {
          certifications: (await liveCards(db, shop.id)).filter(
            (row) => row.personId === person.id,
          ),
          specialtyCertifications: [],
          nitroxCertifications: [],
        },
      });

      expect(decision.admitted).toBe(true);
    });
  });
});

/**
 * **The eraser for a stamp a stranger left.** The forms that write
 * `no_certification_declared_at` are unauthenticated and resolve a person by
 * shop + email, so for a diver the shop holds no card for, anybody with a name
 * and an email address off a manifest could mark them permanently. Until this
 * writer the only thing that cleared it was owner-only erasure of the whole
 * record.
 *
 * Every test below is really one property: **clearing can only reach silence.**
 * It supersedes a statement; it never creates, promotes or touches a card.
 */
describe("clearNoCertificationDeclaration", () => {
  async function stamped() {
    const context = await joiner();
    await recordSelfDeclaredCards(context.db, {
      shopId: context.shop.id,
      personId: context.person.id,
      noCertification: true,
    });
    return context;
  }

  const staffOf = async (db: Awaited<ReturnType<typeof joiner>>["db"], shopId: string) =>
    (await bornAtCounter(db, shopId, "Dana Reyes", "dana@example.com")).person;

  it("supersedes the stamp, names who corrected it, and stops the reader reporting it", async () => {
    const { db, shop, person } = await stamped();
    const staff = await staffOf(db, shop.id);

    const cleared = await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: staff.id,
    });

    expect(cleared).toBe(true);
    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    // Superseded, never deleted: where a record began is history, exactly as
    // `cards.self_declared_at` is kept after a sighting. A shop has to
    // be able to answer "did this diver ever tell us that?".
    expect(row?.noCertificationDeclaredAt).not.toBeNull();
    expect(row?.noCertificationClearedAt).not.toBeNull();
    expect(row?.noCertificationClearedByPersonId).toBe(staff.id);

    const profiles = await listCertificationSummaries(db, shop.id, [person.id]);
    expect(profiles.get(person.id)).toBeUndefined();
  });

  it("cannot turn a claim into evidence — it leaves every card untouched", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "instructor",
    });
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      noCertification: true,
    });
    const staff = await staffOf(db, shop.id);

    await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: staff.id,
    });

    // The "Instructor" claim this diver retracted is still archived, and no row
    // anywhere reached `verified`. Clearing the stamp is a statement about a
    // statement; the only path from claim to evidence is still a card sighting.
    const live = await liveCards(db, shop.id);
    expect(live.filter((row) => row.personId === person.id)).toHaveLength(0);
    const all = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, person.id)));
    expect(all.every((row) => row.status === "pending")).toBe(true);
    expect(all.every((row) => row.identifier === null)).toBe(true);
  });

  it("refuses a person at another shop", async () => {
    const { db, shop, person } = await stamped();
    const [other] = await db
      .insert(shops)
      .values({ name: "Other shop", slug: "other-shop", timezone: "UTC" })
      .returning();

    const cleared = await clearNoCertificationDeclaration(db, {
      shopId: other?.id ?? "",
      personId: person.id,
      byPersonId: person.id,
    });

    expect(cleared).toBe(false);
    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    expect(row?.noCertificationClearedAt).toBeNull();
    const profiles = await listCertificationSummaries(db, shop.id, [person.id]);
    expect(profiles.get(person.id)?.noCertificationDeclared).toBe(true);
  });

  it("reports nothing to clear rather than stamping a correction that did not happen", async () => {
    const { db, shop, person } = await joiner();
    const staff = await staffOf(db, shop.id);

    const cleared = await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: staff.id,
    });

    expect(cleared).toBe(false);
    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    expect(row?.noCertificationClearedAt).toBeNull();
  });

  it("is idempotent — a replayed submit never rewrites who corrected it, or when", async () => {
    const { db, shop, person } = await stamped();
    const first = await staffOf(db, shop.id);
    await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: first.id,
    });
    const [after] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    const { person: second } = await bornAtCounter(db, shop.id, "Sam Ortiz", "sam@example.com");

    const again = await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: second.id,
    });

    expect(again).toBe(false);
    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    expect(row?.noCertificationClearedByPersonId).toBe(first.id);
    expect(row?.noCertificationClearedAt).toEqual(after?.noCertificationClearedAt);
  });

  /**
   * The half that would otherwise be a silent, permanent gate: one correction
   * must not swallow every answer the diver gives afterwards. Nobody chose
   * that, and nothing on any screen would say it had happened.
   */
  it("a later declaration un-clears it, so a fresh answer is heard", async () => {
    const { db, shop, person } = await stamped();
    const staff = await staffOf(db, shop.id);
    await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: staff.id,
    });

    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      noCertification: true,
    });

    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    expect(row?.noCertificationClearedAt).toBeNull();
    const profiles = await listCertificationSummaries(db, shop.id, [person.id]);
    expect(profiles.get(person.id)?.noCertificationDeclared).toBe(true);
  });

  /**
   * The half of that which an **unauthenticated** caller must not be able to
   * reach. `recordSelfDeclaredCards` is posted to by two public forms, and the
   * fact it is writing next to is one a member of staff authored. If a fresh
   * declaration cleared *both* columns, an anonymous poster who knows a diver's
   * name and email could loop the stamp back on with nothing left saying a
   * staffer had ever disagreed — the same shape as the anonymous
   * mutation of a staff-authored field this ADR records, one column over.
   */
  it("a later declaration cannot erase who corrected it", async () => {
    const { db, shop, person } = await stamped();
    const staff = await staffOf(db, shop.id);
    await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: staff.id,
    });

    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      noCertification: true,
    });

    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    // Set, with a null `clearedAt` beside it: *corrected once, and stated again
    // since*. Both facts survive, and the reader still needs only the null test.
    expect(row?.noCertificationClearedByPersonId).toBe(staff.id);
  });

  it("can be cleared again after a re-declaration, recording the staffer who did it", async () => {
    const { db, shop, person } = await stamped();
    const first = await staffOf(db, shop.id);
    await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: first.id,
    });
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      noCertification: true,
    });
    const { person: second } = await bornAtCounter(db, shop.id, "Sam Ortiz", "sam@example.com");

    const again = await clearNoCertificationDeclaration(db, {
      shopId: shop.id,
      personId: person.id,
      byPersonId: second.id,
    });

    expect(again).toBe(true);
    const [row] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.id, person.id));
    expect(row?.noCertificationClearedByPersonId).toBe(second.id);
    const profiles = await listCertificationSummaries(db, shop.id, [person.id]);
    expect(profiles.get(person.id)).toBeUndefined();
  });
});
