"use server";

/**
 * A departure's predicted conditions: crew-entered operating work, open to
 * every staffer (`actions.authz.test.ts`).
 */
import { z } from "zod";
import { holdSend } from "@/db/messages/held-sends";
import { getShopById } from "@/db/shop-setup/shops";
import { editTripConditions } from "@/db/trips/trips";
import { defineAction, land } from "@/features/platform/server-action";
import { depthToMeters, maxEnteredVisibility } from "@/lib/sites/depth-units";
import {
  maxEnteredTemperature,
  minEnteredTemperature,
  temperatureToCelsius,
  temperatureUnitFor,
} from "@/lib/sites/temperature-units";
import { nowDate } from "@/lib/time/clock";
import { tripBound, tripPage } from "./trip-config";

/**
 * Water temperature and visibility arrive in whatever units the shop works in
 * (`shops.temperature_unit` / `shops.depth_unit`), so the real bounds can only
 * be applied once the unit is known — these are the loose outer guards, and
 * `saveConditionsAction` re-reads the shop and re-checks against the shop-unit
 * bounds before converting to the canonical Celsius/metres that get stored.
 * Same shape the dive-site depth entry uses (`dive-sites/new`).
 */
const conditionsSchema = z.object({
  conditionsHold: z.string().optional(),
  conditionsSummary: z.string().trim().max(600),
  waterTemperature: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(-100).max(200).optional(),
  ),
  visibility: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.coerce.number().int().min(0).max(1_000).optional(),
  ),
  surfaceConditions: z.string().trim().max(300),
});

export const saveConditionsAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const back = tripPage(ctx, tripId);
    // Predicted conditions are crew-entered — the divemaster/captain on the water
    // record water temp, viz, and surface state and own the go/no-go call
    // (glossary). This is operating work, not trip definition, so it stays open to
    // all staff even though the rest of Overview is config-gated (H-20260724-staff-role-reach).
    const s = ctx.session;
    const parsed = conditionsSchema.safeParse(Object.fromEntries(ctx.form));
    if (!parsed.success) return land(back, "invalid", { extra: { form: "conditions" } });
    const db = ctx.db;
    // The units come from the shop row, never from the form. A hidden input would
    // let a crafted post store a 27 typed as °C as if it were °F — a 16-degree
    // error on every diver's brief — the same reason the dive-site depth entry
    // re-reads the shop rather than trusting what was submitted.
    const shop = await getShopById(db, s.user.shopId);
    if (!shop) return land(back, "invalid", { extra: { form: "conditions" } });
    const temperatureUnit = temperatureUnitFor(shop);
    const { waterTemperature, visibility } = parsed.data;
    if (
      waterTemperature !== undefined &&
      (waterTemperature < minEnteredTemperature(temperatureUnit) ||
        waterTemperature > maxEnteredTemperature(temperatureUnit))
    ) {
      return land(back, "invalid", { extra: { form: "conditions" } });
    }
    if (visibility !== undefined && visibility > maxEnteredVisibility(shop.depthUnit)) {
      return land(back, "invalid", { extra: { form: "conditions" } });
    }
    const {
      trip: saved,
      holdStarted,
      holdEnded,
    } = await editTripConditions(db, s.user.shopId, tripId, {
      conditionsSummary: parsed.data.conditionsSummary,
      surfaceConditions: parsed.data.surfaceConditions,
      waterTemperatureC:
        waterTemperature === undefined
          ? undefined
          : temperatureToCelsius(waterTemperature, temperatureUnit),
      visibilityMeters:
        visibility === undefined ? undefined : depthToMeters(visibility, shop.depthUnit),
      conditionsHold: parsed.data.conditionsHold === "on",
      changeActorPersonId: s.user.personId,
    });
    // The divers hear the call, held so the save returns at once and Undo can
    // take it back (notifications-11): a published hold, or "we're going" when
    // it lifts. The send re-checks the call when the hold drains.
    const held =
      saved && (holdStarted || holdEnded)
        ? await holdSend(db, {
            shopId: shop.id,
            payload: {
              kind: "conditions_notice",
              tripId,
              call: holdStarted ? "hold" : "going",
              calledAt: nowDate().toISOString(),
            },
            actorPersonId: s.user.personId,
          })
        : null;
    return land(back, saved ? "conditions" : "invalid", {
      extra: { form: "conditions", held: held?.id },
    });
  },
});

export const clearConditionsAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const back = tripPage(ctx, tripId);
    // Crew-entered conditions (see saveConditionsAction) — operating work, open to
    // all staff.
    const s = ctx.session;
    const { trip: saved } = await editTripConditions(ctx.db, s.user.shopId, tripId, {
      changeActorPersonId: s.user.personId,
    });
    return land(back, saved ? "conditions-cleared" : "invalid", { extra: { form: "conditions" } });
  },
});
