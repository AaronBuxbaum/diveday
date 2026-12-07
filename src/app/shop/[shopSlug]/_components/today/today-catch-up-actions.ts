"use server";

import { z } from "zod";
import { acknowledgeTodayCatchUp, initializeTodayCatchUp } from "@/features/day/today-catch-up";
import { verifyTodayCatchUp } from "@/features/day/today-catch-up-token";
import { defineAnswer } from "@/features/platform/server-action";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";

export const markTodayCatchUp = defineAnswer({
  gate: "staff",
  bound: z.object({ mode: z.enum(["initialize", "ack"]), token: z.string() }),
  run: async (ctx, _input, { mode, token }): Promise<void> => {
    const shop = await ctx.shop();
    const now = nowDate();
    const input = { shopId: shop.id, personId: ctx.personId, timeZone: shop.timezone, now };
    const eventIds = verifyTodayCatchUp(token, {
      shopId: shop.id,
      personId: input.personId,
      dayStart: shopDayBounds(now, shop.timezone).from.toISOString(),
      mode,
    });
    if (!eventIds) return;
    if (mode === "initialize") await initializeTodayCatchUp(ctx.db, { ...input, eventIds });
    else {
      await acknowledgeTodayCatchUp(ctx.db, { ...input, eventIds });
      ctx.revalidate(ctx.path());
    }
  },
});
