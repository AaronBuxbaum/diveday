import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { checkoutsOfEitherPurpose, peopleWithRemoved } from "@/db/schema/index";
import { fileScopedShopContext } from "@/test/db";
import { fakeEmail } from "@/test/fakes";
import { sendDueCheckoutRecoveries } from "./store";
import {
  fakeCheckoutProvider,
  HOUR_MS,
  NOW,
  startPendingCheckout,
  stillOpen,
} from "./store.test-support";

const ctx = fileScopedShopContext();

async function pendingCheckoutContext(hoursAgo: number, partySize: 1 | 2 = 1, taxEnabled = false) {
  const context = await startPendingCheckout(ctx, partySize, taxEnabled);
  await context.db
    .update(checkoutsOfEitherPurpose)
    .set({ createdAt: new Date(NOW.getTime() - hoursAgo * HOUR_MS) })
    .where(eq(checkoutsOfEitherPurpose.id, context.checkoutId));
  return context;
}

describe("sendDueCheckoutRecoveries", () => {
  /**
   * The consent half of ADR 20260814-checkout-recovery-is-commercial. The
   * recipient here is an address on a checkout row, not a booking's diver, so
   * the opt-out has to be resolved through that address — and where it cannot
   * be resolved, the mail does not go.
   */
  describe("as a commercial send", () => {
    it("never nudges someone who has opted out of courtesy email", async () => {
      const { db, shop } = await pendingCheckoutContext(3);
      await db
        .update(peopleWithRemoved)
        .set({ courtesyEmailOptOutAt: new Date(NOW.getTime() - 24 * HOUR_MS) })
        .where(
          and(
            eq(peopleWithRemoved.shopId, shop.id),
            eq(peopleWithRemoved.email, "casey-cart@example.com"),
          ),
        );

      const email = fakeEmail();
      const summary = await sendDueCheckoutRecoveries(db, {
        now: NOW,
        emailProvider: email.provider,
        checkoutProvider: fakeCheckoutProvider(stillOpen),
      });

      expect(summary).toMatchObject({ sent: 0, optedOut: 1 });
      expect(email.sent).toHaveLength(0);
      // Left unsent, not marked sent: an opt-out is not a delivery, and the row
      // must not carry a dedup stamp claiming this person was emailed.
      const [row] = await db
        .select()
        .from(checkoutsOfEitherPurpose)
        .where(eq(checkoutsOfEitherPurpose.shopId, shop.id));
      expect(row?.abandonedRecoverySentAt).toBeNull();
    });

    it("does not send to an address no person in the shop answers to", async () => {
      // The checkout's own address, changed to one nobody holds — the case a
      // party checkout can produce, where the submitter is not a diver on it.
      const { db, checkoutId } = await pendingCheckoutContext(3);
      await db
        .update(checkoutsOfEitherPurpose)
        .set({ customerEmail: "someone-else@example.com" })
        .where(eq(checkoutsOfEitherPurpose.id, checkoutId));

      const email = fakeEmail();
      const summary = await sendDueCheckoutRecoveries(db, {
        now: NOW,
        emailProvider: email.provider,
        checkoutProvider: fakeCheckoutProvider(stillOpen),
      });

      // There is no opt-out to honour and no token to mint against, and a
      // commercial mail with no way out of it does not go. Counted rather than
      // silently dropped, and never counted as a passed consent check.
      expect(summary).toMatchObject({ sent: 0, unaddressable: 1, optedOut: 0 });
      expect(email.sent).toHaveLength(0);
      const [row] = await db
        .select()
        .from(checkoutsOfEitherPurpose)
        .where(eq(checkoutsOfEitherPurpose.id, checkoutId));
      // Deliberately still pending: a person row can appear later, and the
      // session ages out of the scan on its own expiry either way.
      expect(row?.status).toBe("pending");
      expect(row?.abandonedRecoverySentAt).toBeNull();
    });

    it("matches the address case-insensitively, like every other people lookup", async () => {
      const { db, checkoutId } = await pendingCheckoutContext(3);
      await db
        .update(checkoutsOfEitherPurpose)
        .set({ customerEmail: "Casey-Cart@Example.com" })
        .where(eq(checkoutsOfEitherPurpose.id, checkoutId));

      const email = fakeEmail();
      const summary = await sendDueCheckoutRecoveries(db, {
        now: NOW,
        emailProvider: email.provider,
        checkoutProvider: fakeCheckoutProvider(stillOpen),
      });

      // A capitalised address is the same person — resolving it as "nobody"
      // would silently turn the opt-out check into a no-op for that recipient.
      expect(summary).toMatchObject({ sent: 1, unaddressable: 0 });
      expect(email.sent).toHaveLength(1);
    });
  });
});
