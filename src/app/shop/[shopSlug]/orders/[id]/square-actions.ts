"use server";
import { z } from "zod";
import { single } from "@/features/platform/form-parse";
import { defineAction, land, reasonNotice } from "@/features/platform/server-action";
import { linkSquareReceipt, releaseSquareReceipt } from "@/features/shop-setup/integrations";

const form = z.object({
  orderId: single(z.uuid()),
  paymentId: single(z.string().trim().min(1).max(192)),
});
export const linkSquareReceiptAction = defineAction({
  gate: "staff",
  input: form,
  invalid: (ctx) => land(ctx.path("orders"), "invalid"),
  run: async (ctx, { orderId, paymentId }) => {
    const outcome = await linkSquareReceipt(ctx.db, {
      shopId: ctx.shopId,
      personId: ctx.personId,
      orderId,
      paymentId,
    });
    return land(ctx.path("orders", orderId), reasonNotice(`square-${outcome}`));
  },
});

export const releaseSquareReceiptAction = defineAction({
  gate: "staff",
  input: form,
  invalid: (ctx) => land(ctx.path("orders"), "invalid"),
  run: async (ctx, { orderId, paymentId }) => {
    const released = await releaseSquareReceipt(ctx.db, {
      shopId: ctx.shopId,
      personId: ctx.personId,
      orderId,
      paymentId,
    });
    return land(ctx.path("orders", orderId), released ? "square-deleted" : "square-invalid");
  },
});
