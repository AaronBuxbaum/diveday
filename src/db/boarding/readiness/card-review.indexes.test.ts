import { describe, expect, it } from "vitest";
import { listStaff } from "@/db/trips/trips";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { reviewCard } from "./card-review";
import { CARD_RULES, type CardKind } from "./card-rules";
import { createCard } from "./certifications";

const KINDS = ["level", "specialty", "nitrox"] as const satisfies readonly CardKind[];
const subject = {
  level: { kind: "level", level: "rescue" },
  specialty: { kind: "specialty", specialty: "wreck" },
  nitrox: { kind: "nitrox" },
} as const;

describe("reviewCard and the indexes on cards", () => {
  it.each(KINDS)("words a taken number only for its own number index (%s)", async (kind) => {
    const { db, shop } = await seededShopContext();
    const staff = await listStaff(db, shop.id);
    const reviewer = staff.find((entry) => entry.roles.includes("instructor"));
    if (!reviewer) throw new Error("seeded shop has no instructor");
    const card = await createCard(db, {
      ...subject[kind],
      shopId: shop.id,
      personId: reviewer.person.id,
      agency: "padi",
      identifier: "INDEX-1",
    });
    if (!card) throw new Error("card did not insert");
    const review = () =>
      reviewCard(db, {
        kind,
        shopId: shop.id,
        certificationId: card.id,
        status: "verified",
        reviewedByPersonId: reviewer.person.id,
      });
    for (const other of KINDS) {
      const index = CARD_RULES[other].liveNumberIndex;
      const answer = whileViolating(db, "cards", index, review);
      if (other === kind && CARD_RULES[kind].refusesTakenNumber) {
        await expect(answer).resolves.toEqual({ ok: false, reason: "duplicate_card" });
      } else {
        await expect(answer).rejects.toMatchObject(thrownViolation(index));
      }
    }
  });
});
