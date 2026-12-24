import { describe, expect, it } from "vitest";
import { createCard, deleteCard } from "@/db/boarding/readiness";
import { CARD_RULES, type CardKind } from "@/db/boarding/readiness/card-rules";
import { listStaff } from "@/db/trips/trips";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { restoreCard } from "./card-restore";

const KINDS = ["level", "specialty", "nitrox"] as const satisfies readonly CardKind[];
const subject = {
  level: { kind: "level", level: "rescue" },
  specialty: { kind: "specialty", specialty: "wreck" },
  nitrox: { kind: "nitrox" },
} as const;

describe("restoreCard and the indexes on cards", () => {
  it.each(KINDS)("answers conflict for its own number index alone (%s)", async (kind) => {
    const { db, shop } = await seededShopContext();
    const staff = await listStaff(db, shop.id);
    const actor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!actor) throw new Error("seeded shop has no instructor");
    const card = await createCard(db, {
      ...subject[kind],
      shopId: shop.id,
      personId: actor.person.id,
      agency: "padi",
      identifier: "INDEX-1",
    });
    if (!card) throw new Error("card did not insert");
    const target = { kind, shopId: shop.id, certificationId: card.id };
    expect(await deleteCard(db, { ...target, deletedByPersonId: actor.person.id })).toBe(true);
    const restore = () => restoreCard(db, { ...target, restoredByPersonId: actor.person.id });
    for (const other of KINDS.filter((entry) => entry !== kind)) {
      const index = CARD_RULES[other].liveNumberIndex;
      await expect(whileViolating(db, "cards", index, restore)).rejects.toMatchObject(
        thrownViolation(index),
      );
    }
    expect(await whileViolating(db, "cards", CARD_RULES[kind].liveNumberIndex, restore)).toBe(
      "conflict",
    );
  });
});
