"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { listPackagesOnSale } from "@/db/money/dive-packages";
import { createDiverPackageOrder } from "@/db/money/orders";
import type { PackageGiftInput } from "@/db/money/package-gifts";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { parseForm } from "@/features/platform/form-parse";
import { defineTokenAnswer, go, leave, publicDoor } from "@/features/platform/token-action";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";

/**
 * The refusal, and what the diver typed: React resets a form after its action
 * runs, so a refusal that did not hand the answers back would make the diver
 * type their name and email again to retry.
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

/**
 * "This is a gift": who the dives go to, and the shop-local date
 * the gift email goes out. Read only when the box is ticked.
 */
const giftSchema = z.object({
  recipientName: z.string().trim().min(1).max(120),
  recipientEmail: z.email().max(200),
  sendOn: z.iso.date(),
});

/** How far ahead a gift email can be set: a birthday next year, not a decade out. */
const GIFT_DAYS_AHEAD_MAX = 366;

/**
 * A diver buys one dive package from the shop's public pages.
 *
 * `shopSlug` is bound on the page, but a bound argument travels with the
 * request like any other, so a caller can name any shop: that is fine, because
 * every shop's packages page is public and the shop is only ever the one the
 * slug resolves to. What a caller cannot steer is the package or its price.
 * The package is looked up again here and again inside
 * `createDiverPackageOrder`, and its price is the row's, so nothing the visitor
 * posts can change what is billed. A raised invoice sends the diver straight to Stripe's hosted page;
 * Stripe's `invoice.paid` webhook then grants the dives through the same
 * `grantPackageEntitlementsForPaidOrder` a staff-raised invoice uses.
 *
 * **A gift** names a recipient and a send date; the buyer still
 * pays and gets the receipt, and the dives land on the recipient's email when
 * the invoice is paid.
 */
export const buyPackageAction = defineTokenAnswer({
  door: publicDoor(z.string()),
  takes: "state",
  run: async (shopSlug, _input, { form: formData }): Promise<PackagePurchaseState> => {
    const echo = parseForm(echoSchema, formData);
    const { error } = await purchase(shopSlug, formData);
    return { error, ...(echo.ok ? echo.data : {}) };
  },
});

async function purchase(shopSlug: string, formData: FormData): Promise<{ error: string }> {
  const t = diverTranslator(await requestLocale());
  const ip = await clientIp();
  if (
    !(await checkRateLimit(rateLimitKey("package-purchase", ip), RATE_LIMITS.packagePurchaseByIp))
      .allowed
  ) {
    return { error: t("common.rateLimited") };
  }

  const parsed = parseForm(purchaseSchema, formData);
  if (!parsed.ok) return { error: t("packages.error.invalid") };
  const email = parsed.data.email.trim().toLowerCase();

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
      email: giftParsed.data.recipientEmail.trim().toLowerCase(),
      sendOn: giftParsed.data.sendOn,
    };
  }
  // Per shop and email: a global bucket would let tapping Buy at one shop
  // spend a diver's tries at every other.
  if (
    !(
      await checkRateLimit(
        rateLimitKey("package-purchase-email", shop.id, email),
        RATE_LIMITS.packagePurchaseByEmail,
      )
    ).allowed
  ) {
    return { error: t("common.rateLimited") };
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
