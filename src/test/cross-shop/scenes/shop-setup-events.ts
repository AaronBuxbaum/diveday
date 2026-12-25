import type { AppDb } from "@/db/client";
import {
  enqueueCheckoutIntegrationEvent,
  enqueueIntegrationEvent,
  enqueueOrderIntegrationEvent,
  enqueueTipIntegrationEvent,
  orderHasIntegrationEvent,
} from "@/db/shop-setup/integration-events";
import { insertTip } from "@/test/tips";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

async function announced(db: AppDb, a: ShopA) {
  await enqueueOrderIntegrationEvent(db, {
    shopId: a.shopId,
    orderId: a.orderId,
    eventType: "order.voided",
    idempotencyKey: "swept-voided",
  });
  const tip = await insertTip(db, {
    shopId: a.shopId,
    bookingId: a.bookingId,
    status: "paid",
    stripeSessionId: "cs_swept_setup_tip",
    amountCents: 1_500,
  });
  return { tipId: tip.id };
}

export const SHOP_SETUP_EVENT_SCENES: readonly Scene[] = [
  scene(announced, ({ shopId }, told, a) => [
    call(orderHasIntegrationEvent, { shopId, orderId: a.orderId, eventType: "order.voided" }),
    call(enqueueIntegrationEvent, {
      shopId,
      eventType: "order.paid",
      entityType: "order",
      entityId: a.orderId,
      idempotencyKey: "swept-any",
      payload: {},
    }),
    call(enqueueOrderIntegrationEvent, {
      shopId,
      orderId: a.orderId,
      eventType: "order.paid",
      idempotencyKey: "swept-order",
    }),
    call(enqueueCheckoutIntegrationEvent, {
      shopId,
      checkoutId: a.checkoutId,
      eventType: "order.paid",
      idempotencyKey: "swept-checkout",
    }),
    call(enqueueTipIntegrationEvent, { shopId, tipId: told.tipId }),
  ]),
];
