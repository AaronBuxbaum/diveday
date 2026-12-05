"use server";

import { z } from "zod";
import { canPersonManagePaymentSettings } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import {
  createShopPromoCode,
  deleteShopPromoCode,
  getShopPromoCodeById,
  retryShopPromoCode,
  setShopPromoEnabled,
} from "@/db/money/shop-promos";
import { getShopById, shopHasFeatureOn } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import { checkbox, formValue, readForm, text } from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { majorToMinor, minorToMajor, toShopCurrency } from "@/lib/money/money";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";

/**
 * Promo codes discount real money on the shop's own Stripe account, so they
 * are owner/manager work like the rest of payment settings (H-20260724-staff-role-reach, ADR
 * 20260724-role-authorization) — re-checked against live roles here, not just
 * hidden from the nav.
 */
async function requirePromoManager() {
  const session = await requireStaffSession();
  const allowed = await canPersonManagePaymentSettings(
    await getDb(),
    session.user.shopId,
    session.user.personId,
  );
  // `shopPath`, not a template: the slug rides in on the session but is still
  // an ordinary string being spliced into a redirect target, and every segment
  // it builds is escaped (src/lib/platform/staff-notices.ts).
  const promos = shopPath(session.user.shopSlug, "promos");
  if (!allowed) revalidateAndRedirect(promos, noticeUrl(promos, "not-authorized"));
  // Promo codes switched off (the Features page): the codes section is gone,
  // so a hand-built post lands on Discounts having minted or changed nothing.
  if (!(await shopHasFeatureOn(await getDb(), session.user.shopId, "promoCodes"))) {
    revalidateAndRedirect(promos);
  }
  return { session, promos };
}

/**
 * A window edge from the form to a `Date`, null for an empty box, undefined for
 * anything that is not a time. The `datetime-local` box posts a wall time with
 * no zone, which is the shop's (the page shows every edge back in it); the undo
 * toast posts the instant it read, which names its own.
 */
function parseInstant(raw: FormDataEntryValue | null, timeZone: string): Date | null | undefined {
  const value = String(raw ?? "").trim();
  if (!value) return null;
  const wall = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2})?$/.exec(value);
  if (wall) {
    const parsed = parseWallTime(wall[1], wall[2]);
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
  scope: z.enum(["all", "trips", "courses"]),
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

export async function createPromoAction(formData: FormData) {
  const { session, promos } = await requirePromoManager();

  const parsed = promoFormSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) revalidateAndRedirect(promos, noticeUrl(promos, "invalid"));
  const window = readForm(promoWindowForm, formData);
  const { timezone } = await shopZone(session.user.shopId);
  const startsAt = parseInstant(window.startsAt, timezone);
  const expiresAt = parseInstant(window.expiresAt, timezone);
  if (startsAt === undefined || expiresAt === undefined) {
    revalidateAndRedirect(promos, noticeUrl(promos, "invalid"));
  }

  const outcome = await createShopPromoCode(await getDb(), {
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
  revalidateAndRedirect(promos, noticeUrl(promos, outcome.ok ? "created" : outcome.reason));
}

export async function setPromoEnabledAction(formData: FormData) {
  const { session, promos } = await requirePromoManager();

  const { promoId, enable } = readForm(promoIdForm, formData);
  if (!promoId) revalidateAndRedirect(promos, noticeUrl(promos, "invalid"));
  const changed = await setShopPromoEnabled(await getDb(), session.user.shopId, promoId, enable);
  revalidateAndRedirect(
    promos,
    noticeUrl(promos, changed ? (enable ? "enabled" : "disabled") : "invalid"),
  );
}

/** Re-run Stripe creation for a `failed` code, unchanged from how it was entered. */
export async function retryPromoAction(formData: FormData) {
  const { session, promos } = await requirePromoManager();

  const { promoId } = readForm(promoIdForm, formData);
  if (!promoId) revalidateAndRedirect(promos, noticeUrl(promos, "invalid"));
  const outcome = await retryShopPromoCode(await getDb(), session.user.shopId, promoId);
  revalidateAndRedirect(
    promos,
    noticeUrl(
      promos,
      outcome.ok ? "created" : outcome.reason === "not_found" ? "invalid" : outcome.reason,
    ),
  );
}

/**
 * Remove a code that never went live — `pending` or `failed` only. No confirm
 * dialog: this is one of the two reversible actions in
 * docs/design/principles.md #7, so it lands immediately and the page renders
 * a land-then-undo `<UndoToast>` instead. `deleteShopPromoCode` has no
 * restore of its own (its doc comment), so the row's fields are read here
 * *before* the delete and carried through the redirect — Undo re-runs
 * `restorePromoAction`, which calls `createShopPromoCode` again with them,
 * same as an ordinary "add a promo".
 */
export async function deletePromoAction(formData: FormData) {
  const { session, promos } = await requirePromoManager();

  const { promoId } = readForm(promoIdForm, formData);
  if (!promoId) revalidateAndRedirect(promos, noticeUrl(promos, "invalid"));
  const db = await getDb();
  const existing = await getShopPromoCodeById(db, session.user.shopId, promoId);
  const deleted = await deleteShopPromoCode(db, session.user.shopId, promoId);
  if (!deleted || !existing) {
    revalidateAndRedirect(promos, noticeUrl(promos, deleted ? "deleted" : "invalid"));
  }

  // The row's fields ride back as `noticeUrl`'s `extra` rather than a
  // hand-assembled `URLSearchParams`: an `undefined` value drops out of the
  // query on its own, which is what the four conditional `.set()` calls this
  // replaced were for.
  // The discount rides back the way the form spelled it: a percent, or the
  // amount in whole currency units, beside which of the two it is.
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
  revalidateAndRedirect(
    promos,
    noticeUrl(promos, "deleted", {
      undoCode: existing.code,
      ...undoDiscount,
      undoScope: existing.scope,
      undoDescription: existing.description || undefined,
      undoStartsAt: existing.startsAt?.toISOString(),
      undoExpiresAt: existing.expiresAt?.toISOString(),
      undoMaxRedemptions: existing.maxRedemptions === null ? undefined : existing.maxRedemptions,
    }),
  );
}

/**
 * Undo a promo delete from the land-then-undo toast. There is no raw-row
 * restore (`deleteShopPromoCode`'s doc comment: neither `pending` nor
 * `failed` codes ever carry a Stripe promotion-code id, so nothing to
 * reinsert would be redeemable) — this genuinely re-runs Stripe creation with
 * the exact fields the toast carried through the redirect, the same path an
 * ordinary "create a promo" takes.
 */
export async function restorePromoAction(formData: FormData) {
  const { session, promos } = await requirePromoManager();

  const parsed = promoFormSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) revalidateAndRedirect(promos, noticeUrl(promos, "restore-failed"));
  const window = readForm(promoWindowForm, formData);
  const { timezone } = await shopZone(session.user.shopId);
  const startsAt = parseInstant(window.startsAt, timezone);
  const expiresAt = parseInstant(window.expiresAt, timezone);
  if (startsAt === undefined || expiresAt === undefined) {
    revalidateAndRedirect(promos, noticeUrl(promos, "restore-failed"));
  }

  const outcome = await createShopPromoCode(await getDb(), {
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
  revalidateAndRedirect(promos, noticeUrl(promos, outcome.ok ? "restored" : "restore-failed"));
}
