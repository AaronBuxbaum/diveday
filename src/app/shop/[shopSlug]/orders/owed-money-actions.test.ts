import { describe, expect, it, vi } from "vitest";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

vi.mock("@/features/accounts/step-up", () => ({ hasRequiredStepUp: vi.fn(async () => true) }));

import { eq } from "drizzle-orm";
import { SETTLEMENT_AFTER_FINAL_STATE } from "@/db/money/payment-operations";
import { paymentOperationIntents } from "@/db/schema";
import { signInAsPerson } from "@/test/harness";
import { markPaymentHoldHandledAction } from "./owed-money-actions";

const ctx = fileScopedShopContext();

async function holdSeenBy(email: string) {
  const { db, shop } = ctx;
  const personId = await seededStaffPersonId(db, shop.id, email);
  await signInAsPerson(personId);
  const [hold] = await db
    .insert(paymentOperationIntents)
    .values({ shopId: shop.id, kind: "refund", errorMessage: SETTLEMENT_AFTER_FINAL_STATE })
    .returning();
  if (!hold) throw new Error("no hold");
  const mark = (id = hold.id) => {
    const form = new FormData();
    form.set("id", id);
    return redirectedTo(() => markPaymentHoldHandledAction(form));
  };
  const read = async () => {
    const [row] = await db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.id, hold.id));
    return row;
  };
  return { personId, back: shopPath(shop.slug, "orders"), mark, read };
}

describe("markPaymentHoldHandledAction", () => {
  it("refuses a captain and leaves the hold waiting", async () => {
    const f = await holdSeenBy(SEEDED_CAPTAIN_EMAIL);
    expect(await f.mark()).toBe(noticeUrl(f.back, "not-authorized-refund"));
    expect(await f.read()).toMatchObject({ status: "started", markedHandledByPersonId: null });
  });

  it("closes it for an owner, under the owner's name", async () => {
    const f = await holdSeenBy(SEEDED_OWNER_EMAIL);
    expect(await f.mark()).toBe(noticeUrl(f.back, "payment-hold-handled"));
    expect(await f.read()).toMatchObject({
      status: "succeeded",
      markedHandledByPersonId: f.personId,
    });
    expect(await f.mark()).toBe(noticeUrl(f.back, "owed-money-gone"));
  });

  it("never sends a malformed id to the database", async () => {
    const f = await holdSeenBy(SEEDED_OWNER_EMAIL);
    expect(await f.mark("nope")).toBe(noticeUrl(f.back, "owed-money-gone"));
  });
});
