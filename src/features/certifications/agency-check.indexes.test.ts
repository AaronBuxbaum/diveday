import { describe, expect, it } from "vitest";
import { CARD_RULES } from "@/db/boarding/readiness/card-rules";
import { cards, peopleWithRemoved } from "@/db/schema";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { wholeCard } from "@/test/whole-card";
import { addAgencyListedCards } from "./agency-check";

describe("addAgencyListedCards and the indexes on cards", () => {
  it("refuses for a number index of a kind it files, and throws the level card's", async () => {
    const { db, shop } = await seededShopContext();
    const [staff] = await listStaff(db, shop.id);
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Lena Ortiz" })
      .returning();
    if (!staff || !diver) throw new Error("fixture insert failed");
    const [checked] = await db
      .insert(cards)
      .values(
        wholeCard({
          kind: "level",
          shopId: shop.id,
          personId: diver.id,
          agency: "naui",
          level: "advanced_open_water",
          identifier: "N-INDEX-1",
          status: "verified",
          reviewedAt: nowDate(),
          reviewedByPersonId: staff.person.id,
          agencyCheckedAt: nowDate(),
        }),
      )
      .returning();
    if (!checked) throw new Error("card did not insert");
    const file = (kind: "nitrox" | "deep") => () =>
      addAgencyListedCards(db, {
        shopId: shop.id,
        personId: diver.id,
        certificationId: checked.id,
        filedByPersonId: staff.person.id,
        cards: [{ kind, evidence: "Listed", cardNumber: null }],
      });
    for (const [kind, rule] of [
      ["nitrox", CARD_RULES.nitrox],
      ["deep", CARD_RULES.specialty],
    ] as const) {
      expect(await whileViolating(db, "cards", rule.liveNumberIndex, file(kind))).toEqual({
        ok: false,
      });
      const level = CARD_RULES.level.liveNumberIndex;
      await expect(whileViolating(db, "cards", level, file(kind))).rejects.toMatchObject(
        thrownViolation(level),
      );
    }
  });
});
