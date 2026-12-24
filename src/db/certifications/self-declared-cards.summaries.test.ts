import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createCard } from "@/db/boarding/readiness";
import { cards } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";
import { listCertificationSummaries, recordSelfDeclaredCards } from "./self-declared-cards";
import { bornAtCounter } from "./self-declared-cards.test-support";

async function joiner(name = "Nora Quinn", email = "nora@example.com") {
  const { db, shop } = ctx;
  const { person } = await bornAtCounter(db, shop.id, name, email);
  return { db, shop, person };
}

const ctx = fileScopedShopContext();

describe("listCertificationSummaries", () => {
  /**
   * A nitrox card a staffer typed carries no self-declared stamp, so the stamp
   * alone cannot say whether anybody checked it.
   */
  it("says whether a nitrox card is verified, apart from whether it is a claim", async () => {
    const { db, shop, person } = await joiner();
    await createCard(db, {
      kind: "nitrox",
      shopId: shop.id,
      personId: person.id,
      agency: "padi",
      identifier: "NX-2428",
    });
    const typed = (await listCertificationSummaries(db, shop.id, [person.id])).get(person.id);
    expect(typed).toMatchObject({ nitrox: true, nitroxSelfDeclared: false, nitroxVerified: false });

    await db
      .update(cards)
      .set({
        reviewedAt: sql`coalesce(reviewed_at, now())`,
        reviewedByPersonId: sql`coalesce(reviewed_by_person_id, person_id)`,
        status: "verified",
      })
      .where(and(eq(cards.kind, "nitrox"), eq(cards.personId, person.id)));
    const checked = (await listCertificationSummaries(db, shop.id, [person.id])).get(person.id);
    expect(checked).toMatchObject({ nitrox: true, nitroxVerified: true });
  });

  it("marks a claim and leaves a real card unmarked", async () => {
    const { db, shop, person } = await joiner();
    const other = await bornAtCounter(db, shop.id, "Rafa Ortiz", "rafa@example.com");
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      level: "open_water",
      nitrox: true,
    });
    const carded = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: other.person.id,
      agency: "padi",
      level: "divemaster",
      identifier: "DM-7",
    });
    if (!carded) throw new Error("setup: card not created");

    const profiles = await listCertificationSummaries(db, shop.id, [person.id, other.person.id]);

    expect(profiles.get(person.id)).toEqual({
      level: "open_water",
      levelSelfDeclared: true,
      noCertificationDeclared: false,
      nitrox: true,
      nitroxSelfDeclared: true,
      nitroxVerified: false,
      verifiedLevel: null,
    });
    expect(profiles.get(other.person.id)).toEqual({
      level: "divemaster",
      levelSelfDeclared: false,
      noCertificationDeclared: false,
      nitrox: false,
      nitroxSelfDeclared: false,
      nitroxVerified: false,
      verifiedLevel: null,
    });
  });

  /**
   * **A card a staffer typed is held, but not verified** (dive-domain review of
   * the demo layer). It carries no self-declared stamp, so `level` reads it
   * plainly, and the dock line greeted it as checked. `verifiedLevel` is the
   * highest rung on a card whose status is `verified`, and nothing else.
   */
  it("names the highest verified level apart from a pending card a staffer typed", async () => {
    const { db, shop, person } = await joiner();
    await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: person.id,
      agency: "padi",
      level: "open_water",
      identifier: "OW-11",
    });
    expect(
      (await listCertificationSummaries(db, shop.id, [person.id])).get(person.id),
    ).toMatchObject({ level: "open_water", levelSelfDeclared: false, verifiedLevel: null });

    await insertCard(
      db,
      { shopId: shop.id, personId: person.id },
      {
        reviewedAt: nowDate(),
        reviewedByPersonId: person.id,
        kind: "level",
        agency: "ssi",
        level: "advanced_open_water",
        identifier: "AOW-12",
        status: "verified",
      },
    );
    await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: person.id,
      agency: "naui",
      level: "rescue",
      identifier: "RD-13",
    });
    expect(
      (await listCertificationSummaries(db, shop.id, [person.id])).get(person.id),
    ).toMatchObject({ level: "rescue", verifiedLevel: "advanced_open_water" });
  });

  it("has nothing to say about a joiner who said nothing", async () => {
    const { db, shop, person } = await joiner();

    const profiles = await listCertificationSummaries(db, shop.id, [person.id]);

    expect(profiles.get(person.id)).toBeUndefined();
  });

  /**
   * The one summary with no card behind it at all. It has to exist — the
   * alternative is that the most safety-relevant answer on the form is the one
   * that renders as an empty row, which is where this started.
   */
  it("reports a joiner whose only answer was that they hold no card", async () => {
    const { db, shop, person } = await joiner();
    await recordSelfDeclaredCards(db, {
      shopId: shop.id,
      personId: person.id,
      noCertification: true,
    });

    const profiles = await listCertificationSummaries(db, shop.id, [person.id]);

    expect(profiles.get(person.id)).toEqual({
      level: null,
      levelSelfDeclared: false,
      noCertificationDeclared: true,
      nitrox: false,
      nitroxSelfDeclared: false,
      nitroxVerified: false,
      verifiedLevel: null,
    });
  });
});
