"use server";

import { z } from "zod";
import {
  grantTripCredit,
  redeemTripCredit,
  type TripCreditResult,
} from "@/features/money/trip-credit";
import { defineAnswer } from "@/features/platform/server-action";
import {
  currencyFractionDigits,
  majorToMinor,
  SHOP_CURRENCIES,
  type ShopCurrency,
} from "@/lib/money/money";
import { STAFF_TRIP_CREDIT_REASONS } from "@/lib/money/trip-credit";

const fields = z.object({
  kind: z.enum(["grant", "redeem"]),
  personId: z.uuid(),
  attemptId: z.uuid(),
  currency: z.enum(SHOP_CURRENCIES),
  amount: z.string().max(100).optional(),
  reason: z.enum(STAFF_TRIP_CREDIT_REASONS).optional(),
  bookingId: z.uuid().optional(),
  expectedFareCents: z.coerce.number().int().positive().optional(),
});
type Refusal = Extract<TripCreditResult, { ok: false }>;
export type TripCreditActionState =
  | null
  | Refusal
  | {
      ok: true;
      kind: "grant" | "redeem";
      amountCents: number;
      balanceCents: number;
      currency: ShopCurrency;
    };

export const tripCreditAction = defineAnswer({
  gate: "staff",
  takes: "state",
  input: fields,
  invalid: (): TripCreditActionState => ({ ok: false, reason: "invalid" }),
  run: async (ctx, input): Promise<TripCreditActionState> => {
    const scope = {
      shopId: ctx.shopId,
      actorPersonId: ctx.personId,
      personId: input.personId,
      attemptId: input.attemptId,
      currency: input.currency,
    };
    let result: TripCreditResult;
    if (input.kind === "grant") {
      const raw = input.amount ?? "";
      if (
        !/^\d+(?:\.\d+)?$/.test(raw) ||
        (raw.split(".")[1]?.length ?? 0) > currencyFractionDigits(input.currency) ||
        !input.reason
      )
        return { ok: false, reason: "invalid" };
      result = await grantTripCredit(ctx.db, {
        ...scope,
        amountCents: majorToMinor(Number(raw), input.currency),
        reason: input.reason,
      });
    } else {
      if (!input.bookingId || !input.expectedFareCents) return { ok: false, reason: "invalid" };
      result = await redeemTripCredit(ctx.db, {
        ...scope,
        bookingId: input.bookingId,
        expectedFareCents: input.expectedFareCents,
      });
    }
    if (!result.ok) return result;
    ctx.revalidate(ctx.path("divers", input.personId));
    if (input.bookingId) ctx.revalidate(ctx.path());
    return {
      ok: true,
      kind: input.kind,
      amountCents: result.amountCents,
      balanceCents: result.balanceCents,
      currency: input.currency,
    };
  },
});
