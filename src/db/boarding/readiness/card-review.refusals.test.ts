import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { cards, peopleWithRemoved } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { reverseCardReview, reviewCard } from "./card-review";
import { CARD_RULES, type CardKind } from "./card-rules";

const between = vi.hoisted(() => ({ readAndWrite: () => {} }));

vi.mock("@/lib/boarding/readiness", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/boarding/readiness")>();
  return {
    ...actual,
    cardUndoRefusal: (...args: Parameters<typeof actual.cardUndoRefusal>) => {
      between.readAndWrite();
      return actual.cardUndoRefusal(...args);
    },
  };
});

const ctx = fileScopedShopContext();

async function diverAndReviewer(email: string) {
  const { db, shop } = ctx;
  const [reviewer] = await listStaff(db, shop.id);
  const [diver] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Rhea Refused", email })
    .returning();
  if (!reviewer || !diver) throw new Error("fixture missing");
  const onFile = { shopId: shop.id, personId: diver.id, agency: "padi" } as const;
  return { db, shop, reviewerId: reviewer.person.id, onFile };
}

describe("a card review's refusals", () => {
  it("answers a sighted number already on another card as a refusal", async () => {
    const { db, shop, reviewerId, onFile } = await diverAndReviewer("rhea-taken@example.com");
    const [, claim] = await db
      .insert(cards)
      .values([
        { ...onFile, kind: "nitrox", identifier: "RHEA-TAKEN" },
        { ...onFile, kind: "nitrox", identifier: null, selfDeclaredAt: nowDate() },
      ])
      .returning();
    if (!claim) throw new Error("card insert failed");

    const outcome = await reviewCard(db, {
      kind: "nitrox",
      shopId: shop.id,
      certificationId: claim.id,
      status: "verified",
      reviewedByPersonId: reviewerId,
      sighting: { agency: "padi", identifier: "RHEA-TAKEN" },
    });

    expect(outcome).toEqual({ ok: false, reason: "duplicate_card" });
  });

  const subjects = {
    level: { level: "open_water" },
    specialty: { specialty: "wreck" },
    nitrox: {},
  } as const;
  const undone = { level: "stale", specialty: "ok", nitrox: "ok" };

  it("names what an Undo does to each kind the rules name", () => {
    expect(Object.keys(undone)).toEqual(Object.keys(CARD_RULES));
  });

  it.each<CardKind>(["level", "specialty", "nitrox"])(
    "answers an agency check landing on a %s review after its Undo read it",
    async (kind) => {
      const { db, shop, reviewerId, onFile } = await diverAndReviewer(`rhea-${kind}@example.com`);
      const reviewedAt = nowDate();
      const [card] = await db
        .insert(cards)
        .values({
          ...onFile,
          ...subjects[kind],
          kind,
          identifier: `RHEA-${kind}`,
          status: "verified",
          reviewedAt,
          reviewedByPersonId: reviewerId,
        })
        .returning();
      if (!card) throw new Error("card insert failed");
      let landed: Promise<unknown> = Promise.resolve();
      between.readAndWrite = () => {
        landed = db
          .update(cards)
          .set({ agencyCheckedAt: reviewedAt })
          .where(eq(cards.id, card.id))
          .execute();
      };

      const outcome = await reverseCardReview(db, {
        kind,
        shopId: shop.id,
        certificationId: card.id,
        reviewedAt,
      });
      await landed;

      expect(outcome.ok ? "ok" : outcome.reason).toBe(undone[kind]);
    },
  );
});
