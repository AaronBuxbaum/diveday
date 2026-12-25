import { describe, expect, it, vi } from "vitest";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { fileScopedShopContext } from "@/test/db";
import {
  redirectedTo,
  SEEDED_CAPTAIN_EMAIL,
  SEEDED_OWNER_EMAIL,
  seededStaffPersonId,
} from "@/test/staff-session";

const ctx = fileScopedShopContext();

/** The Orders index's refund of money paid after a checkout closed. */

vi.mock("@/features/accounts/step-up", () => ({
  hasRequiredStepUp: vi.fn(async () => true),
}));
vi.mock("@/features/accounts/security-step-up", () => ({
  stepUpChallengeUrl: vi.fn(() => "/step-up"),
}));
vi.mock("@/features/money/unattributed-refunds", () => ({
  attributeUnattributedRefund: vi.fn(async () => ({ status: "attributed", remainingCents: 0 })),
}));
vi.mock("@/features/money/checkouts-paid-after-close", () => ({
  refundPaidAfterCloseCheckout: vi.fn(async () => ({ status: "refunded", amountCents: 100 })),
}));

import { refundPaidAfterCloseCheckout } from "@/features/money/checkouts-paid-after-close";
import { attributeUnattributedRefund } from "@/features/money/unattributed-refunds";
import { signInAsPerson } from "@/test/harness";
import { matchStripeRefundAction, refundPaidAfterCloseAction } from "./actions";

const CHECKOUT_ID = "00000000-0000-4000-8000-000000000002";

async function as(email: string) {
  const { db, shop } = ctx;
  const personId = await seededStaffPersonId(db, shop.id, email);
  await signInAsPerson(personId);
  return { shopId: shop.id, personId, back: shopPath(shop.slug, "orders") };
}

function form(checkoutId: string) {
  const data = new FormData();
  data.set("checkoutId", checkoutId);
  return data;
}

describe("refundPaidAfterCloseAction", () => {
  it("refuses a captain before any refund", async () => {
    const { back } = await as(SEEDED_CAPTAIN_EMAIL);
    expect(await redirectedTo(() => refundPaidAfterCloseAction(form(CHECKOUT_ID)))).toBe(
      noticeUrl(back, "not-authorized-refund"),
    );
    expect(refundPaidAfterCloseCheckout).not.toHaveBeenCalled();
  });

  it("refunds an owner's checkout in the owner's own shop", async () => {
    const { shopId, personId, back } = await as(SEEDED_OWNER_EMAIL);
    expect(await redirectedTo(() => refundPaidAfterCloseAction(form(CHECKOUT_ID)))).toBe(
      noticeUrl(back, "paid-after-close-refunded"),
    );
    // The staffer who sent it is who the activity log names.
    expect(refundPaidAfterCloseCheckout).toHaveBeenCalledWith(expect.anything(), {
      shopId,
      checkoutId: CHECKOUT_ID,
      actorPersonId: personId,
    });
  });

  it("never sends a malformed id to the database", async () => {
    vi.mocked(refundPaidAfterCloseCheckout).mockClear();
    const { back } = await as(SEEDED_OWNER_EMAIL);
    expect(await redirectedTo(() => refundPaidAfterCloseAction(form("nope")))).toBe(
      noticeUrl(back, "paid-after-close-failed"),
    );
    expect(refundPaidAfterCloseCheckout).not.toHaveBeenCalled();
  });
});

const INTENT_ID = "00000000-0000-4000-8000-000000000003";
const BOOKING_ID = "00000000-0000-4000-8000-000000000004";

function matchForm(intentId: string, bookingId: string) {
  const data = new FormData();
  data.set("intentId", intentId);
  data.set("bookingId", bookingId);
  return data;
}

/** Issue #2293: staff say which seat a refund made in Stripe on a party's checkout was for. */
describe("matchStripeRefundAction", () => {
  it("refuses a captain before anything is matched", async () => {
    vi.mocked(attributeUnattributedRefund).mockClear();
    const { back } = await as(SEEDED_CAPTAIN_EMAIL);
    expect(
      await redirectedTo(() => matchStripeRefundAction(matchForm(INTENT_ID, BOOKING_ID))),
    ).toBe(noticeUrl(back, "not-authorized-refund"));
    expect(attributeUnattributedRefund).not.toHaveBeenCalled();
  });

  it("matches in the owner's own shop, naming the owner", async () => {
    vi.mocked(attributeUnattributedRefund).mockClear();
    const { shopId, personId, back } = await as(SEEDED_OWNER_EMAIL);
    expect(
      await redirectedTo(() => matchStripeRefundAction(matchForm(INTENT_ID, BOOKING_ID))),
    ).toBe(noticeUrl(back, "stripe-refund-matched"));
    expect(attributeUnattributedRefund).toHaveBeenCalledWith(expect.anything(), {
      shopId,
      intentId: INTENT_ID,
      actorPersonId: personId,
      target: { bookingId: BOOKING_ID },
    });
  });

  it("matches a canceled seat's held money by its hold", async () => {
    vi.mocked(attributeUnattributedRefund).mockClear();
    const { back } = await as(SEEDED_OWNER_EMAIL);
    const form = new FormData();
    form.set("intentId", INTENT_ID);
    form.set("holdId", BOOKING_ID);
    expect(await redirectedTo(() => matchStripeRefundAction(form))).toBe(
      noticeUrl(back, "stripe-refund-matched"),
    );
    expect(attributeUnattributedRefund).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ target: { holdId: BOOKING_ID } }),
    );
  });

  it("matches the failed refund a new one was made for, naming no seat", async () => {
    vi.mocked(attributeUnattributedRefund).mockClear();
    const { back } = await as(SEEDED_OWNER_EMAIL);
    const form = new FormData();
    form.set("intentId", INTENT_ID);
    form.set("failedRefund", "yes");
    expect(await redirectedTo(() => matchStripeRefundAction(form))).toBe(
      noticeUrl(back, "stripe-refund-matched"),
    );
    expect(attributeUnattributedRefund).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ target: "failed_refund" }),
    );
  });

  it("says when part of the refund still waits for a seat", async () => {
    vi.mocked(attributeUnattributedRefund).mockResolvedValueOnce({
      status: "attributed",
      remainingCents: 500,
    });
    const { back } = await as(SEEDED_OWNER_EMAIL);
    expect(
      await redirectedTo(() => matchStripeRefundAction(matchForm(INTENT_ID, BOOKING_ID))),
    ).toBe(noticeUrl(back, "stripe-refund-partly-matched"));
  });

  it("never sends a malformed id to the database", async () => {
    vi.mocked(attributeUnattributedRefund).mockClear();
    const { back } = await as(SEEDED_OWNER_EMAIL);
    expect(await redirectedTo(() => matchStripeRefundAction(matchForm("nope", BOOKING_ID)))).toBe(
      noticeUrl(back, "stripe-refund-not-matched"),
    );
    expect(attributeUnattributedRefund).not.toHaveBeenCalled();
  });
});
