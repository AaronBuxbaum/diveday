import { eq, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  consumeEntitlementsForBooking,
  countConsumedEntitlementsForBookings,
  countDivesSpentOnBooking,
  countSpendableDives,
  createDivePackage,
  diverPackageBalance,
  grantPackageEntitlements,
  grantPackageEntitlementsForPaidOrder,
  listSpendableEntitlements,
  packageDivesForBooking,
  releaseEntitlementsForBooking,
  singleDivePriceOnSale,
  spendableDivesForTrip,
} from "@/db/money/dive-packages";
import { orderLineItems, tripsWithDeleted } from "@/db/schema";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { insertOrder, PRICE, seatWithOpenOrder } from "./money-rows";

async function paidPackage(db: AppDb, a: ShopA) {
  const seat = await seatWithOpenOrder(db, a);
  const product = await createDivePackage(db, {
    shopId: a.shopId,
    name: "Ledger ten",
    diveCount: 10,
    priceCents: PRICE,
    scope: "all",
    validUntil: null,
  });
  if (!product) throw new Error("no package was written");
  const sold = async (stripeInvoiceId: string) => {
    const orderId = await insertOrder(db, a, {
      personId: seat.personId,
      stripeInvoiceId,
      status: "paid",
      paidAt: a.now,
      amountPaidCents: PRICE,
    });
    await db.insert(orderLineItems).values({
      shopId: a.shopId,
      orderId,
      kind: "dive_package",
      description: "Ledger ten",
      quantity: 1,
      unitAmountCents: PRICE,
      packageId: product.id,
    });
    return orderId;
  };
  const orderId = await sold("in_swept_package");
  await grantPackageEntitlements(db, {
    shopId: a.shopId,
    packageId: product.id,
    personId: seat.personId,
    orderId,
    diveCount: 3,
    validUntil: null,
  });
  const trip = { courseId: null, plannedDives: 1 };
  await consumeEntitlementsForBooking(db, {
    shopId: a.shopId,
    personId: seat.personId,
    bookingId: seat.bookingId,
    trip,
  });
  return { ...seat, packageId: product.id, ungrantedOrderId: await sold("in_swept_ungranted") };
}

export const MONEY_PACKAGE_SCENES: readonly Scene[] = [
  scene(paidPackage, ({ shopId, staffId }, sold) => [
    call(listSpendableEntitlements, shopId, sold.personId),
    call(spendableDivesForTrip, shopId, [sold.personId], { courseId: null }),
    call(countSpendableDives, shopId, sold.personId),
    call(diverPackageBalance, shopId, sold.personId),
    call(countDivesSpentOnBooking, shopId, sold.bookingId),
    call(packageDivesForBooking, {
      shopId,
      personId: sold.personId,
      bookingId: sold.bookingId,
      timeZone: "UTC",
    }),
    call(countConsumedEntitlementsForBookings, shopId, [sold.bookingId]),
    call(consumeEntitlementsForBooking, {
      shopId,
      personId: sold.personId,
      bookingId: sold.bookingId,
      trip: { courseId: null, plannedDives: 2 },
    }),
    call(releaseEntitlementsForBooking, shopId, sold.bookingId),
    call(grantPackageEntitlementsForPaidOrder, { shopId, orderId: sold.ungrantedOrderId }),
    call(createDivePackage, {
      shopId,
      name: "Five dives",
      diveCount: 5,
      priceCents: 4_000,
      scope: "fun_dives",
      validUntil: null,
      createdByPersonId: staffId,
    }),
    call(grantPackageEntitlements, {
      shopId,
      packageId: sold.packageId,
      personId: sold.personId,
      orderId: sold.ungrantedOrderId,
      diveCount: 1,
      validUntil: null,
    }),
  ]),
  scene(
    (db, a) =>
      db
        .update(tripsWithDeleted)
        .set({ priceCents: sql`${tripsWithDeleted.plannedDives} * ${PRICE}` })
        .where(eq(tripsWithDeleted.shopId, a.shopId)),
    ({ shopId }) => [call(singleDivePriceOnSale, shopId)],
  ),
];
