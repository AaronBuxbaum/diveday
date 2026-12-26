"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import {
  createShopPromoCode,
  deleteShopPromoCode,
  getShopPromoCodeById,
  retryShopPromoCode,
  setShopPromoEnabled,
} from "@/db/money/shop-promos";
import { getShopById } from "@/db/shop-setup/shops";
import { checkbox, formValue, text } from "@/features/platform/form-parse";
import {
  type ActionContext,
  defineAction,
  land,
  reasonNotice,
} from "@/features/platform/server-action";
import { majorToMinor, minorToMajor, toShopCurrency } from "@/lib/money/money";
import { PROMO_SCOPES } from "@/lib/money/promo-codes";
import { parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import { promoGates } from "./promo-gates";

/**
 * Promo codes discount real money on the shop's own Stripe account, so they are owner/manager work
 * like the rest of payment settings (H-20260724-staff-role-reach, ADR 20260724-role-authorization)
 * — re-checked against live roles here, not just hidden from the nav.
 */
function promoContext(ctx: ActionContext) {
  return { session: ctx.session, promos: ctx.path("promos") };
}

/**
 * A window edge from the form to a `Date`, null for an empty box, undefined for anything that is
 * not a time.
 */
function parseInstant(raw: FormDataEntryValue | null, timeZone: string): Date | null | undefined {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  const [, date, time] = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/.exec(value) ?? [];
  if (date && time) {
    const parsed = parseWallTime(date, time);
    return parsed ? wallTimeToUtc(parsed, timeZone) : undefined;
  }
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

const promoFormSchema = z.object({
  code: z.string().trim().min(1).max(40),
  description: z.string().trim().max(200),
  discount: z.coerce.number().finite().min(0).max(10_000_000),
  discountKind: z.enum(["percent", "amount"]).default("percent"),
  scope: z.enum(PROMO_SCOPES),
  maxRedemptions: z.union([z.literal(""), z.coerce.number().int().min(1).max(100_000)]),
});

/** The discount the form asked for, as the two columns `createShopPromoCode` takes. */
async function discountFromForm(
  shopId: string,
  form: { discount: number; discountKind: "percent" | "amount" },
): Promise<{ discountPercent?: number; discountAmountCents?: number }> {
  if (form.discountKind === "percent") return { discountPercent: form.discount };
  const currency = toShopCurrency((await getShopById(await getDb(), shopId))?.currency);
  return { discountAmountCents: majorToMinor(form.discount, currency) };
}

/** The zone a code's window is typed in. */
async function shopZone(shopId: string): Promise<{ timezone: string }> {
  const shop = await getShopById(await getDb(), shopId);
  return { timezone: shop?.timezone ?? "UTC" };
}

/** A code's window, read raw for `parseInstant` to narrow. */
const promoWindowForm = z.object({ startsAt: formValue(), expiresAt: formValue() });
const promoIdForm = z.object({ promoId: text(), enable: checkbox("true") });

export const createPromoAction = defineAction({
  gate: promoGates,
  input: promoWindowForm,
  run: async (ctx, window) => {
    const { session, promos } = promoContext(ctx);

    const parsed = promoFormSchema.safeParse(Object.fromEntries(ctx.form));
    if (!parsed.success) return land(promos, "invalid");
    const { timezone } = await shopZone(session.user.shopId);
    const startsAt = parseInstant(window.startsAt, timezone);
    const expiresAt = parseInstant(window.expiresAt, timezone);
    if (startsAt === undefined || expiresAt === undefined) {
      return land(promos, "invalid");
    }

    const outcome = await createShopPromoCode(ctx.db, {
      shopId: session.user.shopId,
      code: parsed.data.code,
      description: parsed.data.description,
      ...(await discountFromForm(session.user.shopId, parsed.data)),
      scope: parsed.data.scope,
      startsAt,
      expiresAt,
      maxRedemptions: parsed.data.maxRedemptions === "" ? null : parsed.data.maxRedemptions,
      createdByPersonId: session.user.personId,
    });
    return land(promos, outcome.ok ? "created" : reasonNotice(outcome.reason));
  },
});

export const setPromoEnabledAction = defineAction({
  gate: promoGates,
  input: promoIdForm,
  run: async (ctx, { promoId, enable }) => {
    const { session, promos } = promoContext(ctx);
    if (!promoId) return land(promos, "invalid");
    const changed = await setShopPromoEnabled(ctx.db, session.user.shopId, promoId, enable);
    return land(promos, changed ? (enable ? "enabled" : "disabled") : "invalid");
  },
});

/** Re-run Stripe creation for a `failed` code, unchanged from how it was entered. */
export const retryPromoAction = defineAction({
  gate: promoGates,
  input: promoIdForm,
  run: async (ctx, { promoId }) => {
    const { session, promos } = promoContext(ctx);
    if (!promoId) return land(promos, "invalid");
    const outcome = await retryShopPromoCode(ctx.db, session.user.shopId, promoId);
    return land(
      promos,
      outcome.ok
        ? "created"
        : outcome.reason === "not_found"
          ? "invalid"
          : reasonNotice(outcome.reason),
    );
  },
});

/** Remove a code that never went live — `pending` or `failed` only. */
export const deletePromoAction = defineAction({
  gate: promoGates,
  input: promoIdForm,
  run: async (ctx, { promoId }) => {
    const { session, promos } = promoContext(ctx);
    if (!promoId) return land(promos, "invalid");
    const db = ctx.db;
    const existing = await getShopPromoCodeById(db, session.user.shopId, promoId);
    const deleted = await deleteShopPromoCode(db, session.user.shopId, promoId);
    if (!deleted || !existing) {
      return land(promos, deleted ? "deleted" : "invalid");
    }

    // The row's fields ride back as `noticeUrl`'s `extra` rather than a hand-assembled
    // `URLSearchParams`: an `undefined` value drops out of the query on its own.
    const undoDiscount =
      existing.discountAmountCents !== null
        ? {
            undoDiscount: minorToMajor(
              existing.discountAmountCents,
              toShopCurrency((await getShopById(db, session.user.shopId))?.currency),
            ),
            undoDiscountKind: "amount",
          }
        : { undoDiscount: existing.discountPercent ?? undefined, undoDiscountKind: "percent" };
    return land(promos, "deleted", {
      extra: {
        undoCode: existing.code,
        ...undoDiscount,
        undoScope: existing.scope,
        undoDescription: existing.description || undefined,
        undoStartsAt: existing.startsAt?.toISOString(),
        undoExpiresAt: existing.expiresAt?.toISOString(),
        undoMaxRedemptions: existing.maxRedemptions === null ? undefined : existing.maxRedemptions,
      },
    });
  },
});

/** Undo a promo delete from the land-then-undo toast. */
export const restorePromoAction = defineAction({
  gate: promoGates,
  input: promoWindowForm,
  run: async (ctx, window) => {
    const { session, promos } = promoContext(ctx);

    const parsed = promoFormSchema.safeParse(Object.fromEntries(ctx.form));
    if (!parsed.success) return land(promos, "restore-failed");
    const { timezone } = await shopZone(session.user.shopId);
    const startsAt = parseInstant(window.startsAt, timezone);
    const expiresAt = parseInstant(window.expiresAt, timezone);
    if (startsAt === undefined || expiresAt === undefined) {
      return land(promos, "restore-failed");
    }

    const outcome = await createShopPromoCode(ctx.db, {
      shopId: session.user.shopId,
      code: parsed.data.code,
      description: parsed.data.description,
      ...(await discountFromForm(session.user.shopId, parsed.data)),
      scope: parsed.data.scope,
      startsAt,
      expiresAt,
      maxRedemptions: parsed.data.maxRedemptions === "" ? null : parsed.data.maxRedemptions,
      createdByPersonId: session.user.personId,
    });
    return land(promos, outcome.ok ? "restored" : "restore-failed");
  },
});
