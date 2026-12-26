import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { expireGroupHolds } from "@/db/bookings/bookings";
import { startBookingCheckout } from "@/db/money/checkouts";
import { checkoutContextFor, startInput } from "@/db/money/checkouts.test-support";
import { bookings } from "@/db/schema";
import { getReadyPageData } from "@/features/boarding/ready";
import { nowDate } from "@/lib/time/clock";
import { markArrived } from "@/test/arrivals";
import { fileScopedShopContext } from "@/test/db";
import { recordingCheckout } from "@/test/fakes";

const checkoutContext = checkoutContextFor(fileScopedShopContext());
const past = () => new Date(nowDate().getTime() - 5 * 60_000);

describe("a checked-in diver whose group hold has passed", () => {
  it("opens a payment page with no hold on the seat", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    await markArrived(db, bookingIds[0] ?? "");
    const stripe = recordingCheckout();
    expect(
      await startBookingCheckout(
        db,
        startInput(shop.id, reef.id, bookingIds.slice(0, 1)),
        stripe.provider,
      ),
    ).toMatchObject({ ok: true });
  });
  it("can still pay for the seat the sweep now keeps", async () => {
    const { db, shop, reef, bookingIds } = await checkoutContext();
    const id = bookingIds[0] ?? "";
    await db.update(bookings).set({ groupHoldUntil: past() }).where(eq(bookings.id, id));
    await markArrived(db, id);
    expect(await expireGroupHolds(db)).toBe(0);
    const page = await getReadyPageData(db, { shopId: shop.id, bookingId: id });
    const stripe = recordingCheckout();
    const paid = await startBookingCheckout(
      db,
      startInput(shop.id, reef.id, [id]),
      stripe.provider,
    );
    expect({
      kind: page?.kind,
      canPay: page?.kind === "live" && page.canPay,
      hold: page && "groupHoldUntil" in page && page.groupHoldUntil !== null,
      paid: paid.ok ? "ok" : paid.reason,
    }).toEqual({ kind: "live", canPay: true, hold: false, paid: "ok" });
  });
});
