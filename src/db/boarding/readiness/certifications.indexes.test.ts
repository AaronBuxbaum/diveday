import { describe, expect, it } from "vitest";
import { listStaff } from "@/db/trips/trips";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { CARD_RULES, type CardKind } from "./card-rules";
import { createCard } from "./certifications";

const KINDS = ["level", "specialty", "nitrox"] as const satisfies readonly CardKind[];
const subject = {
  level: { kind: "level", level: "rescue" },
  specialty: { kind: "specialty", specialty: "wreck" },
  nitrox: { kind: "nitrox" },
} as const;

describe("createCard and the indexes on cards", () => {
  it.each(KINDS)("answers null for its own number index alone (%s)", async (kind) => {
    const { db, shop } = await seededShopContext();
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("seeded shop has no staff");
    const file = () =>
      createCard(db, {
        ...subject[kind],
        shopId: shop.id,
        personId: staff.person.id,
        agency: "padi",
        identifier: "INDEX-1",
      });
    expect(await whileViolating(db, "cards", CARD_RULES[kind].liveNumberIndex, file)).toBeNull();
    for (const other of KINDS.filter((entry) => entry !== kind)) {
      const index = CARD_RULES[other].liveNumberIndex;
      await expect(whileViolating(db, "cards", index, file)).rejects.toMatchObject(
        thrownViolation(index),
      );
    }
  });
});
