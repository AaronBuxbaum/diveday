import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { markCheckoutPaidBySessionId, startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { checkoutsOfEitherPurpose, tripsWithDeleted } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { fakeCheckout } from "@/test/fakes";
import { retirePendingCheckoutIfRepriced } from "./reprice";

const checkoutContext = checkoutContextFor(fileScopedShopContext());

it("never retires a paid checkout for a price that changed afterwards", async () => {
  const { db, shop, reef, bookingIds } = await checkoutContext();
  const start = await startBookingCheckout(
    db,
    startInput(shop.id, reef.id, bookingIds),
    fakeCheckout(),
  );
  if (!start.ok) throw new Error(start.reason);
  const paid = await markCheckoutPaidBySessionId(db, {
    stripeSessionId: start.checkout.stripeSessionId,
  });
  if (!paid) throw new Error("checkout did not settle");
  await db
    .update(tripsWithDeleted)
    .set({ priceCents: 99_000 })
    .where(eq(tripsWithDeleted.id, reef.id));

  expect(await retirePendingCheckoutIfRepriced(db, shop.id, paid)).toEqual(paid);
  const [kept] = await db
    .select()
    .from(checkoutsOfEitherPurpose)
    .where(eq(checkoutsOfEitherPurpose.id, paid.id));
  expect(kept?.status).toBe("completed");
});
