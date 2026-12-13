"use server";

import { z } from "zod";
import { redeemOwnTripCredit } from "@/features/money/trip-credit";
import { defineTokenAction, go } from "@/features/platform/token-action";
import { SHOP_CURRENCIES } from "@/lib/money/money";
import { base } from "./action-helpers";
import { readyWriteDoor } from "./ready-doors";

/**
 * Pay the fare from the diver's own trip credit, only through a link that
 * reached them on the contact on file. The page binds the attempt and the
 * fare it drew.
 */
export const spendTripCreditFromReady = defineTokenAction({
  door: {
    bound: z.tuple([z.string(), z.string(), z.enum(SHOP_CURRENCIES), z.number()]),
    open: async ([token, attemptId, currency, expectedFareCents]) => {
      const opening = await readyWriteDoor.open(token);
      if (!opening.ok) return opening;
      return { ok: true, opened: { ...opening.opened, attemptId, currency, expectedFareCents } };
    },
  },
  run: async (ctx) => {
    const { token } = ctx;
    if (!ctx.delivered) return go(`${base(token)}?error=pay`);
    const result = await redeemOwnTripCredit(ctx.db, {
      token,
      attemptId: ctx.attemptId,
      currency: ctx.currency,
      expectedFareCents: ctx.expectedFareCents,
    });
    if (!result.ok) return go(`${base(token)}?error=pay`);
    return go(`${base(token)}?pay=paid`, { revalidate: [base(token)] });
  },
});
