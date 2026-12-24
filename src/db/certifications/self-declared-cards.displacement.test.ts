import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createCard, reviewCard } from "@/db/boarding/readiness";
import { cards } from "@/db/schema";
import { isUnsightedSelfDeclaration } from "@/lib/boarding/readiness";
import { cardReviewerId } from "@/test/card-reviewer";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";
import { recordSelfDeclaredCards } from "./self-declared-cards";
import { bornAtCounter, liveCards } from "./self-declared-cards.test-support";

async function joiner(name = "Nora Quinn", email = "nora@example.com") {
  const { db, shop } = ctx;
  const { person } = await bornAtCounter(db, shop.id, name, email);
  return { db, shop, person };
}

const ctx = fileScopedShopContext();

describe("recordSelfDeclaredCards", () => {
  /**
   * **The anti-displacement rule.** Anyone can post an existing diver's email
   * address to these forms and land on that diver's real `people` row. A real
   * card must therefore win outright — not be overwritten, not be downgraded,
   * and not be sat next to by a louder claim.
   */
  describe("never displaces a card the shop actually holds", () => {
    it("writes nothing when a verified card is already on file", async () => {
      const { db, shop, person } = await joiner();
      const card = await createCard(db, {
        kind: "level",
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        level: "open_water",
        identifier: "OW-1234",
      });
      if (!card) throw new Error("setup: card not created");
      await reviewCard(db, {
        kind: "level",
        reviewedByPersonId: await cardReviewerId(db, shop.id),
        shopId: shop.id,
        certificationId: card.id,
        status: "verified",
      });

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "instructor",
      });

      expect(outcome.level).toBe("card_on_file");
      const mine = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]?.level).toBe("open_water");
      expect(mine[0]?.status).toBe("verified");
      expect(mine[0]?.identifier).toBe("OW-1234");
    });

    it("writes nothing when a staff-captured card is merely pending", async () => {
      const { db, shop, person } = await joiner();
      await createCard(db, {
        kind: "level",
        shopId: shop.id,
        personId: person.id,
        agency: "ssi",
        level: "open_water",
        identifier: "SSI-99",
      });

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "divemaster",
      });

      // A staffer already holding the card outranks a claim whatever its
      // review state — `pending` there means "typed, not yet looked up", not
      // "unproven".
      expect(outcome.level).toBe("card_on_file");
      const mine = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(mine).toHaveLength(1);
      expect(mine[0]?.level).toBe("open_water");
    });

    /**
     * **The hole in this rule, and the worst bug this feature shipped with.**
     *
     * A card the diver declared and a staffer has since **sighted** keeps its
     * `selfDeclaredAt` stamp forever — provenance is history, and the ADR chose
     * that deliberately. The guard asked `selfDeclaredAt === null` ("is this row
     * not self-declared"), which such a row answers *false* to, so it did not
     * count as a card on file: the row was picked as the joiner's "own earlier
     * statement" and its `level` overwritten while `status: 'verified'`, the
     * agency, the real card number and `reviewedAt` all stayed put.
     *
     * An anonymous POST carrying nothing but the diver's email address and the
     * shop's public slug therefore turned a verified Open Water card into a
     * verified **Instructor** card with a genuine number on it — clearing
     * `decideTripAdmission`, every `hasVerifiedCertificationAtLeast` course
     * prerequisite, and `certificationBlocker` (so the manifest read *ready*),
     * and lifting the diver's depth advisory to 40 m. Nothing on the staff
     * record would have looked wrong, because the same predicate decides
     * whether the diver page renders it as a claim.
     */
    it("writes nothing when the shop has since sighted the card behind an earlier claim", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
      });
      const [claim] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      if (!claim) throw new Error("setup: declaration not recorded");
      const sighted = await reviewCard(db, {
        kind: "level",
        reviewedByPersonId: await cardReviewerId(db, shop.id),
        shopId: shop.id,
        certificationId: claim.id,
        status: "verified",
        sighting: { agency: "padi", identifier: "OW-9090", level: "open_water" },
      });
      expect(sighted.ok).toBe(true);
      const [before] = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "instructor",
      });

      expect(outcome.level).toBe("card_on_file");
      const mine = (await liveCards(db, shop.id)).filter((row) => row.personId === person.id);
      expect(mine).toHaveLength(1);
      // Not "the level is still open_water" but "the row did not move at all":
      // the stamp is the field the nitrox form of this bug corrupted, and
      // `reviewedAt` is what an incident review would read.
      expect(mine[0]).toEqual(before);
      expect(mine[0]?.level).toBe("open_water");
      expect(mine[0]?.status).toBe("verified");
      expect(mine[0]?.identifier).toBe("OW-9090");
    });
  });

  describe("never displaces a nitrox card the shop actually holds", () => {
    it("writes nothing when a staff-captured nitrox card is on file", async () => {
      const { db, shop, person } = await joiner();
      await createCard(db, {
        kind: "nitrox",
        shopId: shop.id,
        personId: person.id,
        agency: "padi",
        identifier: "NX-100",
      });

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        nitrox: true,
      });

      expect(outcome.nitrox).toBe("card_on_file");
      const rows = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
      expect(rows).toHaveLength(1);
      expect(rows[0]?.selfDeclaredAt).toBeNull();
    });

    /**
     * The same one-line bug as the level twin above. A nitrox row has no level
     * to escalate, so what it corrupted instead was `selfDeclaredAt` on a card
     * a staffer had sighted — anonymously re-dating the provenance of the row
     * that authorizes a gas fill.
     */
    it("writes nothing when the shop has since sighted the card behind an earlier tick", async () => {
      const { db, shop, person } = await joiner();
      await recordSelfDeclaredCards(db, { shopId: shop.id, personId: person.id, nitrox: true });
      const [claim] = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
      if (!claim) throw new Error("setup: declaration not recorded");
      await reviewCard(db, {
        kind: "nitrox",
        reviewedByPersonId: await cardReviewerId(db, shop.id),
        shopId: shop.id,
        certificationId: claim.id,
        status: "verified",
        sighting: { agency: "padi", identifier: "NX-4242" },
      });
      const [before] = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));

      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        nitrox: true,
      });

      expect(outcome.nitrox).toBe("card_on_file");
      const rows = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual(before);
    });
  });
});

describe('the SQL and TypeScript spellings of "a real card" agree', () => {
  /**
   * `isUnsightedSelfDeclaration` (TypeScript, over a row in memory) and
   * `isRealCard` (SQL, inside an existence query) are the same rule written
   * twice, and two spellings of one rule is precisely the shape that produced
   * the anti-displacement bug this file was fixed for. So the agreement is
   * asserted rather than maintained by care: every combination of the two
   * columns that decide it goes through both paths.
   */
  const shapes = [
    { name: "verified with a declaration stamp", status: "verified", declared: true, real: true },
    { name: "verified with no stamp", status: "verified", declared: false, real: true },
    {
      name: "pending with no stamp (a staff capture)",
      status: "pending",
      declared: false,
      real: true,
    },
    { name: "pending with a stamp (a live claim)", status: "pending", declared: true, real: false },
  ] as const;

  for (const shape of shapes) {
    it(`treats a nitrox card that is ${shape.name} as ${shape.real ? "real" : "a claim"}`, async () => {
      const { db, shop, person } = await joiner();
      await insertCard(
        db,
        { shopId: shop.id, personId: person.id },
        {
          kind: "nitrox",
          agency: "padi",
          identifier: `EAN-${shape.status}-${shape.declared}`,
          status: shape.status,
          selfDeclaredAt: shape.declared ? new Date("2026-08-14T00:00:00Z") : null,
          reviewedAt: shape.status === "verified" ? new Date("2026-08-14T00:00:00Z") : null,
          reviewedByPersonId: shape.status === "verified" ? person.id : null,
        },
      );

      // The TypeScript side, over the row itself.
      const [row] = await db
        .select()
        .from(cards)
        .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
      if (!row) throw new Error("setup: nitrox row not written");
      expect(!isUnsightedSelfDeclaration(row)).toBe(shape.real);

      // The SQL side, read through the guard that uses it: a real card blocks a
      // level claim, a live claim does not.
      const outcome = await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
      });
      expect(outcome.level).toBe(shape.real ? "card_on_file" : "recorded");
    });
  }
});

describe("the anti-displacement rule reaches every table", () => {
  it("drops a level claim for a diver whose only real card is a sighted nitrox one", async () => {
    const { db, shop, person } = await joiner();
    const card = await createCard(db, {
      kind: "nitrox",
      shopId: shop.id,
      personId: person.id,
      agency: "padi",
      identifier: "EAN-4242",
    });
    if (!card) throw new Error("setup: nitrox card not created");
    await reviewCard(db, {
      kind: "nitrox",
      reviewedByPersonId: await cardReviewerId(db, shop.id),
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
    });

    expect(
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
      }),
    ).toMatchObject({ level: "card_on_file" });

    const rows = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.personId, person.id)));
    expect(rows).toHaveLength(0);
  });

  it("drops a level claim for a diver whose only real card is a specialty", async () => {
    const { db, shop, person } = await joiner();
    const specialty = await createCard(db, {
      kind: "specialty",
      shopId: shop.id,
      personId: person.id,
      agency: "padi",
      specialty: "deep",
      identifier: "DEEP-77",
    });
    if (!specialty) throw new Error("setup: specialty card not created");

    expect(
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
      }),
    ).toMatchObject({ level: "card_on_file" });
  });

  it("still records a level for a diver the shop holds nothing for", async () => {
    // The guard must not swallow the ordinary case it exists around.
    const { db, shop, person } = await joiner();
    expect(
      await recordSelfDeclaredCards(db, {
        shopId: shop.id,
        personId: person.id,
        level: "open_water",
      }),
    ).toMatchObject({ level: "recorded" });
  });
});
