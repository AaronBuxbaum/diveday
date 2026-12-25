import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createCard, reviewCard } from "@/db/boarding/readiness";
import { loadDiverExportBundleInput } from "@/db/export";
import { cards, certificationJuniorReviews, peopleWithRemoved } from "@/db/schema/index";
import { createDiver } from "@/features/people/divers/store";
import { anonymizeDiver } from "@/features/records/anonymize";
import { fileScopedShopContext } from "@/test/db";
import { insertCard } from "@/test/rows";
import { recordJuniorCardStatus } from "./certification-junior";

const ctx = fileScopedShopContext();

async function setup() {
  const { db, shop } = ctx;
  const diver = await createDiver(db, { shopId: shop.id, fullName: "Junior Evidence" });
  if (!diver) throw new Error("diver missing");
  const [staff] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(
      and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Dana Reyes")),
    );
  if (!staff) throw new Error("staff missing");
  const card = await createCard(db, {
    kind: "level",
    shopId: shop.id,
    personId: diver.id,
    agency: "naui",
    level: "open_water",
    identifier: `J-${diver.id}`,
  });
  if (!card) throw new Error("card missing");
  return { db, shop, diver, staff, card };
}

describe("junior card sighting", () => {
  it("requires a verified card and records each correction with the staff member", async () => {
    const { db, shop, diver, staff, card } = await setup();
    const input = {
      shopId: shop.id,
      personId: diver.id,
      certificationId: card.id,
      byPersonId: staff.id,
    };
    expect(await recordJuniorCardStatus(db, { ...input, juniorStatus: "junior" })).toMatchObject({
      ok: false,
    });
    expect(
      (
        await reviewCard(db, {
          kind: "level",
          shopId: shop.id,
          certificationId: card.id,
          status: "verified",
          reviewedByPersonId: staff.id,
        })
      ).ok,
    ).toBe(true);
    expect(await recordJuniorCardStatus(db, { ...input, juniorStatus: "junior" })).toMatchObject({
      ok: true,
    });
    expect(await recordJuniorCardStatus(db, { ...input, juniorStatus: "full" })).toMatchObject({
      ok: true,
    });
    const [current] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.id, card.id), eq(cards.kind, "level")));
    expect(current).toMatchObject({
      juniorStatus: "full",
      juniorStatusVerifiedByPersonId: staff.id,
      juniorStatusVerifiedAt: expect.any(Date),
    });
    const history = await db
      .select()
      .from(certificationJuniorReviews)
      .where(eq(certificationJuniorReviews.certificationId, card.id));
    expect(history.map((entry) => entry.juniorStatus).sort()).toEqual(["full", "junior"]);
    expect(
      history.every(
        (entry) => entry.recordedByPersonId === staff.id && entry.personId === diver.id,
      ),
    ).toBe(true);
  });

  it("rejects a mismatched shop or person and never lets the post turn a claim into a verified card", async () => {
    const { db, shop, diver, staff, card } = await setup();
    const input = {
      shopId: shop.id,
      personId: diver.id,
      certificationId: card.id,
      byPersonId: staff.id,
      juniorStatus: "full" as const,
    };
    expect(
      await recordJuniorCardStatus(db, {
        ...input,
        shopId: "00000000-0000-4000-8000-000000000001",
      }),
    ).toMatchObject({ ok: false });
    expect(await recordJuniorCardStatus(db, { ...input, personId: staff.id })).toMatchObject({
      ok: false,
    });
    expect(
      await recordJuniorCardStatus(db, { ...input, personId: crypto.randomUUID() }),
    ).toMatchObject({ ok: false, reason: "not_found" });
    expect(await recordJuniorCardStatus(db, input)).toMatchObject({ ok: false });
    const [current] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.id, card.id), eq(cards.kind, "level")));
    expect(current).toMatchObject({ status: "pending", juniorStatus: null });
  });

  it("erases the diver's card-status history with their data", async () => {
    const { db, shop, diver, staff, card } = await setup();
    await reviewCard(db, {
      kind: "level",
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
      reviewedByPersonId: staff.id,
    });
    await recordJuniorCardStatus(db, {
      shopId: shop.id,
      personId: diver.id,
      certificationId: card.id,
      byPersonId: staff.id,
      juniorStatus: "junior",
    });
    expect(
      (await anonymizeDiver(db, { shopId: shop.id, personId: diver.id, actorPersonId: staff.id }))
        .ok,
    ).toBe(true);
    expect(
      await db
        .select()
        .from(certificationJuniorReviews)
        .where(eq(certificationJuniorReviews.personId, diver.id)),
    ).toEqual([]);
    const [current] = await db
      .select()
      .from(cards)
      .where(and(eq(cards.id, card.id), eq(cards.kind, "level")));
    expect(current?.juniorStatus).toBeNull();
  });

  it("exports a diver's own review history without another diver's", async () => {
    const { db, shop, diver, staff, card } = await setup();
    const other = await createDiver(db, { shopId: shop.id, fullName: "Another Junior" });
    if (!other) throw new Error("other diver missing");
    const otherCard = await createCard(db, {
      kind: "level",
      shopId: shop.id,
      personId: other.id,
      agency: "sdi",
      level: "open_water",
      identifier: `K-${other.id}`,
    });
    if (!otherCard) throw new Error("other card missing");
    for (const cert of [card, otherCard]) {
      await reviewCard(db, {
        kind: "level",
        shopId: shop.id,
        certificationId: cert.id,
        status: "verified",
        reviewedByPersonId: staff.id,
      });
      await recordJuniorCardStatus(db, {
        shopId: shop.id,
        personId: cert.personId,
        certificationId: cert.id,
        byPersonId: staff.id,
        juniorStatus: "junior",
      });
    }
    const bundle = await loadDiverExportBundleInput(db, shop.id, diver.id);
    const history = bundle?.tables.find(
      (table) => table.file === "certification_junior_reviews.csv",
    );
    expect(history?.rows).toHaveLength(1);
    expect(JSON.stringify(history)).toContain(card.id);
    expect(JSON.stringify(history)).not.toContain(otherCard.id);
  });

  it("records junior status on a level card only, never on a nitrox card keyed by its id", async () => {
    const { db, shop, diver, staff } = await setup();
    const gas = await insertCard(
      db,
      { shopId: shop.id, personId: diver.id },
      {
        reviewedByPersonId: diver.id,
        kind: "nitrox",
        agency: "naui",
        identifier: `JN-${diver.id}`,
        status: "verified",
        reviewedAt: new Date("2026-10-01T00:00:00Z"),
      },
    );
    expect(
      await recordJuniorCardStatus(db, {
        shopId: shop.id,
        personId: diver.id,
        certificationId: gas.id,
        byPersonId: staff.id,
        juniorStatus: "junior",
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    const reviews = await db
      .select()
      .from(certificationJuniorReviews)
      .where(eq(certificationJuniorReviews.certificationId, gas.id));
    expect(reviews).toHaveLength(0);
  });
});
