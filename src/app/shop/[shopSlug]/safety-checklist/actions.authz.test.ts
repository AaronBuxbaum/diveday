import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createChecklistItem } from "@/db/boarding/pre-departure-check";
import { preDepartureChecklistItems } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

/** The checklist register's writes are owner/manager work, checked against live roles. */

import { signInAsPerson } from "@/test/harness";
import { text } from "@/test/narrow";
import {
  addChecklistItemAction,
  deleteChecklistItemAction,
  moveChecklistItemAction,
} from "./actions";

describe("the safety checklist actions", () => {
  it("refuse a captain, leave the item in place and never say it was removed", async () => {
    const { db, shop } = ctx;
    const owner = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    const captain = await seededStaffPersonId(db, shop.id, SEEDED_CAPTAIN_EMAIL);
    const made = await createChecklistItem(db, {
      shopId: shop.id,
      personId: owner,
      label: "Spare oxygen bottle",
    });
    expect(made.ok).toBe(true);
    const live = () =>
      db
        .select()
        .from(preDepartureChecklistItems)
        .where(
          and(
            eq(preDepartureChecklistItems.shopId, shop.id),
            isNull(preDepartureChecklistItems.deletedAt),
          ),
        );
    const before = await live();
    const itemId = text(before.find((row) => row.label === "Spare oxygen bottle")?.id);

    await signInAsPerson(captain);
    const refused = `/shop/${shop.slug}/settings?notice=not-authorized`;

    const remove = new FormData();
    remove.set("itemId", itemId);
    const deleted = await redirectedTo(() => deleteChecklistItemAction(remove));
    expect(deleted).toBe(refused);
    expect(deleted).not.toContain("checklist-item-deleted");

    const add = new FormData();
    add.set("label", "Captain's line");
    expect(await redirectedTo(() => addChecklistItemAction(add))).toBe(refused);

    const move = new FormData();
    move.set("itemId", itemId);
    move.set("direction", "down");
    expect(await redirectedTo(() => moveChecklistItemAction(move))).toBe(refused);

    expect((await live()).map((row) => row.label)).toEqual(before.map((row) => row.label));
  });
});
