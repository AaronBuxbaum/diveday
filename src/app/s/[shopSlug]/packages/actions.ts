"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { listPackagesOnSale } from "@/db/money/dive-packages";
import { createDiverPackageOrder } from "@/db/money/orders";
import type { PackageGiftInput } from "@/db/money/package-gifts";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { parseForm } from "@/features/platform/form-parse";
import { defineTokenAnswer, go, leave, publicDoor } from "@/features/platform/token-action";
import { requestTranslator } from "@/i18n/request";
import { toEmail } from "@/lib/people/email";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * The refusal, and what the diver typed: React resets a form after its action runs, so a refusal
 * that did not hand the answers back would make the diver type their name and email again to retry.
 */
export type PackagePurchaseState = {
  error?: string;
  name?: string;
  email?: string;
  packageId?: string;
  gift?: string;
  recipientName?: string;
  recipientEmail?: string;
  sendOn?: string;
};

/** What the diver typed, handed back as-is (bounded) so a refusal does not lose it. */
const typedBack = z
  .unknown()
  .optional()
  .transform((value) => (typeof value === "string" ? value.slice(0, 200) : undefined));
const echoSchema = z.object({
  name: typedBack,
  email: typedBack,
  packageId: typedBack,
  gift: typedBack,
  recipientName: typedBack,
  recipientEmail: typedBack,
  sendOn: typedBack,
});

const purchaseSchema = z.object({
  packageId: z.uuid(),
  name: z.string().trim().min(1).max(120),
  email: z.email().max(200),
});

/** "This is a gift": who the dives go to, and the shop-local date the gift email goes out. */
const giftSchema = z.object({
  recipientName: z.string().trim().min(1).max(120),
  recipientEmail: z.email().max(200),
  sendOn: z.iso.date(),
});

/** How far ahead a gift email can be set: a birthday next year, not a decade out. */
const GIFT_DAYS_AHEAD_MAX = 366;

/** A diver buys one dive package from the shop's public pages. */
export const buyPackageAction = defineTokenAnswer({
  door: publicDoor(z.string(), {
    limits: [
      { bucket: "package-purchase", config: RATE_LIMITS.packagePurchaseByIp, per: "address" },
      {
        bucket: "package-purchase-email",
        config: RATE_LIMITS.packagePurchaseByEmail,
        // Per shop and email: a global bucket would let tapping Buy at one shop
        // spend a diver's tries at every other.
        per: ({ bound: shopSlug, form }) => {
          const parsed = parseForm(purchaseSchema, form);
          return parsed.ok ? `${shopSlug}:${toEmail(parsed.data.email)}` : null;
        },
        spend: "once-others-allow",
      },
    ],
    limited: async ({ form }) => ({
      error: (await requestTranslator()).t("common.rateLimited"),
      ...typedAnswers(form),
    }),
  }),
  takes: "state",
  run: async (shopSlug, _input, { form: formData }): Promise<PackagePurchaseState> => {
    const { error } = await purchase(shopSlug, formData);
    return { error, ...typedAnswers(formData) };
  },
});

function typedAnswers(formData: FormData) {
  const echo = parseForm(echoSchema, formData);
  return echo.ok ? echo.data : {};
}

async function purchase(shopSlug: string, formData: FormData): Promise<{ error: string }> {
  const { t } = await requestTranslator();
  const parsed = parseForm(purchaseSchema, formData);
  if (!parsed.ok) return { error: t("packages.error.invalid") };
  const email = toEmail(parsed.data.email);

  const db = await getDb();
  const shop = await getShopBySlug(db, shopSlug);
  if (!shop) return { error: t("packages.error.notOnSale") };

  let gift: PackageGiftInput | undefined;
  if (formData.get("gift") === "yes") {
    const giftParsed = parseForm(giftSchema, formData);
    // The date is the shop's: "today" is today where the dives are taken.
    const today = calendarDateInTimezone(nowDate(), shop.timezone);
    if (
      !giftParsed.ok ||
      giftParsed.data.sendOn < today ||
      giftParsed.data.sendOn > shiftCalendarDate(today, GIFT_DAYS_AHEAD_MAX)
    ) {
      return { error: t("packages.error.gift") };
    }
    gift = {
      fullName: giftParsed.data.recipientName,
      email: toEmail(giftParsed.data.recipientEmail),
      sendOn: giftParsed.data.sendOn,
    };
  }
  const pkg = (await listPackagesOnSale(db, shop.id)).find(
    (row) => row.id === parsed.data.packageId,
  );
  if (!pkg) return { error: t("packages.error.notOnSale") };

  const result = await createDiverPackageOrder(db, {
    shopId: shop.id,
    packageId: pkg.id,
    fullName: parsed.data.name,
    email,
    lineDescription: t("packages.invoiceLine", { packageName: pkg.name, count: pkg.diveCount }),
    ...(gift ? { gift } : {}),
  });
  if (result.ok) {
    const url = result.order.hostedInvoiceUrl;
    // Only ever off to Stripe's own https page; anything else is a failure to
    // say so, never a redirect to wherever a stored string points.
    if (url?.startsWith("https://")) leave(go(url));
    return { error: t("packages.error.failed") };
  }
  switch (result.reason) {
    case "not_on_sale":
      return { error: t("packages.error.notOnSale") };
    case "not_connected":
    case "tax_location_required":
      return { error: t("packages.error.unavailable", { shopName: shop.name }) };
    case "invalid":
      return { error: t("packages.error.invalid") };
    case "stripe_failed":
      return { error: t("packages.error.failed") };
  }
}
