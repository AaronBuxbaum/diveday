"use server";

import { z } from "zod";
import { recordLocalOrderReceipt, voidLocalOrder } from "@/features/money/local-orders";
import { arrive, defineAction, defineAnswer, land } from "@/features/platform/server-action";
import { dispatchIntegrationsAfterResponse } from "@/features/shop-setup/integrations";
import { purchaseAmount } from "@/lib/money/purchase-lines";
import { shopPath } from "@/lib/platform/staff-notices";
import { isUuid } from "@/lib/platform/uuid";
import { voidLocalOrderGate } from "./_lib/order-gates";

export type LocalReceiptState = { error: "invalid" | null };
const receiptFields = z.object({
  orderId: z.uuid(),
  attemptId: z.uuid(),
  expectedTotalCents: z.coerce.number().int().positive(),
  currency: z.string().regex(/^[a-z]{3}$/),
  collection: z.enum(["cash", "card_machine", "bank_transfer", "other"]),
  tax: z.string(),
  tip: z.string(),
  receiptReference: z.string().trim().max(100),
});
export const recordLocalReceiptAction = defineAnswer({
  gate: "staff",
  takes: "state",
  run: async (ctx, _input): Promise<LocalReceiptState> => {
    const session = ctx.session;
    const raw: Record<string, FormDataEntryValue> = {};
    for (const key of Object.keys(receiptFields.shape)) {
      const values = ctx.form.getAll(key);
      if (values.length !== 1 || typeof values[0] !== "string") return { error: "invalid" };
      raw[key] = values[0];
    }
    const parsed = receiptFields.safeParse(raw);
    if (!parsed.success) return { error: "invalid" };
    const input = parsed.data;
    const taxCents = input.tax.trim()
      ? purchaseAmount(input.tax.trim(), input.currency)
      : undefined;
    const tipCents = input.tip.trim() ? purchaseAmount(input.tip.trim(), input.currency) : 0;
    if (taxCents === null || tipCents === null) return { error: "invalid" };
    const result = await recordLocalOrderReceipt(ctx.db, {
      ...input,
      shopId: session.user.shopId,
      actorPersonId: session.user.personId,
      taxCents,
      tipCents,
      receiptReference: input.receiptReference || null,
    });
    if (!result.ok) return { error: "invalid" };
    dispatchIntegrationsAfterResponse();
    const back = shopPath(session.user.shopSlug, "orders", input.orderId);
    arrive(land(back, "local-receipt-recorded"));
  },
});
export const voidLocalOrderAction = defineAction({
  gate: "staff",
  asks: voidLocalOrderGate,
  run: async (ctx, _input) => {
    const session = ctx.session;
    const value = ctx.form.get("orderId");
    const index = shopPath(session.user.shopSlug, "orders");
    if (typeof value !== "string" || !isUuid(value)) return land(index, "local-order-invalid");
    const back = shopPath(session.user.shopSlug, "orders", value);
    if (!(await ctx.allowed())) return ctx.refuse(back);
    const result = await voidLocalOrder(ctx.db, {
      shopId: session.user.shopId,
      orderId: value,
      actorPersonId: session.user.personId,
    });
    return land(back, result.ok ? "local-order-voided" : "local-order-invalid");
  },
});
