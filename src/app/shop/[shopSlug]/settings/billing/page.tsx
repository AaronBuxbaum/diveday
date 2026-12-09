import type { Metadata } from "next";
import { FlashParams } from "@/components/FlashParams";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { requireShopSurface } from "@/features/accounts/session";
import {
  billingConfigFromEnvironment,
  percentBillingFromEnvironment,
  planCopyParams,
  planMoney,
} from "@/features/money/billing";
import {
  canPersonManageBilling,
  getBillingPage,
  getBillingPercentMonth,
  holdsLiveSubscription,
  shopPricing,
  subscriptionSnapshot,
} from "@/features/money/billing-page";
import { pricingConfig } from "@/features/money/pricing-flags";
import { requestLocale } from "@/i18n/request";
import { type StaffMessageKey, staffTranslator } from "@/i18n/staff-messages";
import { percentFeeCents } from "@/lib/money/billing/pricing-plans";
import { type BillingStatus, billableFrom, billingStanding } from "@/lib/money/billing/standing";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { formatCalendarDate, formatCalendarMonth } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { formatDateWithYear, formatMoneyCents } from "@/lib/time/format";
import { utcToWallTime } from "@/lib/time/zoned";
import { settingsPaneClass } from "../_components/settings-pane";
import { billingNoticeMessages } from "../sub-page-notices";
import { openBillingPortalAction, startBillingCheckoutAction } from "./actions";

// See the sibling settings sub-pages (ADR 20260804-instant-navigation).
export const instant = true;

/** Static metadata resolves before locale negotiation, so it stays English. */
export const metadata: Metadata = { title: "Billing — DiveDay" };

/**
 * The badge beside the plan. A shop with no card has none: that is the
 * ordinary free state (ADR 20261124-free-shops-no-trial), and the Add a card
 * button already says it.
 */
type BadgedStatus = Exclude<BillingStatus, "no_card">;

const STATUS_TONE: Record<BadgedStatus, BadgeTone> = {
  free_term: "primary",
  active: "success",
  past_due: "danger",
  canceled: "neutral",
};

const STATUS_KEY: Record<Exclude<BadgedStatus, "free_term">, StaffMessageKey> = {
  active: "billing.status.active",
  past_due: "billing.status.pastDue",
  canceled: "billing.status.canceled",
};

/**
 * **What this shop pays DiveDay, and the one button that changes it** (ADR
 * 20261007-subscription-billing). One card: the plan, where the shop stands,
 * the next date money moves, and a door to Stripe.
 *
 * Owner only. Everything on it is read from `shop_subscriptions`, which only
 * the billing webhook writes; the button opens Checkout or the Customer
 * Portal, and Stripe does the rest, including emailing every invoice.
 *
 * Until the three `BILLING_STRIPE_*` values are set the card states that billing
 * is not on and offers no button; the plan still reads true, because it is
 * DiveDay's own fact. Nothing anywhere locks or degrades on
 * what this page shows (no paywall; `isInGoodStanding` is the seam a future
 * gate would read).
 */
export default async function BillingSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ shopSlug: string }>;
  searchParams: Promise<{ notice?: string }>;
}) {
  const { shopSlug } = await params;
  const { notice } = await searchParams;
  const { db, shop } = await requireShopSurface(shopSlug, {
    allow: canPersonManageBilling,
    refusal: { notice: "billing-not-authorized" },
  });

  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const banner = noticeFromParam(notice, billingNoticeMessages(t));
  const { subscription: row } = await getBillingPage(db, shop.id);
  const now = nowDate();
  // Resolve the configured offer, preserving this shop’s subscription terms.
  // Percentage billing also requires its metered price and meter.
  const terms = shopPricing(row, pricingConfig());
  const percentPlan = terms.plan === "percent_of_volume";
  const billingOn = billingConfigFromEnvironment() !== null;
  const configured = billingOn && (!percentPlan || percentBillingFromEnvironment() !== null);
  const standing = billingStanding({
    now,
    timeZone: shop.timezone,
    freeTermEndsOn: row?.freeTermEndsOn ?? null,
    subscription: subscriptionSnapshot(row),
  });
  const date = (value: Date) => formatDateWithYear(value, locale, shop.timezone);

  const status = standing.status;
  const badge =
    status === "no_card" ? null : (
      <Badge tone={STATUS_TONE[status]}>
        {status === "free_term"
          ? t("billing.status.freeTerm", {
              date: row?.freeTermEndsOn ? formatCalendarDate(row.freeTermEndsOn, locale) : "",
            })
          : t(STATUS_KEY[status])}
      </Badge>
    );

  // The one date money next moves, or stops: a scheduled charge, an end the
  // owner chose.
  const dateFact = standing.nextChargeAt
    ? { label: t("billing.plan.nextCharge"), value: date(standing.nextChargeAt) }
    : standing.endsAt
      ? { label: t("billing.plan.endsOn"), value: date(standing.endsAt) }
      : null;

  const description = shop.isDemo
    ? t("billing.demo")
    : configured
      ? undefined
      : billingOn
        ? t("billing.plan.percentNotConfigured")
        : t("billing.notConfigured");

  // The percent plan's running month and its last closed one, in the shop's zone.
  type FeeFact = {
    heading: string;
    currency: string;
    volumeCents: number;
    feeCents: number;
    basisPoints: number;
    refundCreditCents: number;
    carryCents: number;
    estimated: boolean;
    pendingEvidence: boolean;
  };
  let percentFacts: FeeFact[] = [];
  // A shop with no card owes nothing on what it collects, so there is no
  // running month to show until a card is added.
  if (percentPlan && !shop.isDemo && row?.subscribedAt) {
    const wall = utcToWallTime(now, shop.timezone);
    const month = { year: wall.year, month: wall.month };
    const months = await getBillingPercentMonth(
      db,
      shop.id,
      month,
      shop.timezone,
      billableFrom({
        now,
        timeZone: shop.timezone,
        freeTermEndsOn: row.freeTermEndsOn,
        subscribedAt: row.subscribedAt,
      }),
    );
    percentFacts = months.flatMap(({ currency, volumeCents, statement, pendingEvidence }) => [
      {
        heading: t("billing.plan.thisMonth"),
        currency,
        volumeCents,
        feeCents: percentFeeCents(volumeCents, terms.basisPoints),
        basisPoints: terms.basisPoints,
        refundCreditCents: 0,
        carryCents: 0,
        estimated: true,
        pendingEvidence,
      },
      ...(statement
        ? [
            {
              heading: t("billing.plan.lastMonth", {
                month: formatCalendarMonth(statement.month, locale),
              }),
              currency: statement.currency,
              volumeCents: statement.volumeCents,
              feeCents: statement.feeCents,
              basisPoints: statement.basisPoints,
              refundCreditCents: statement.refundCreditCents,
              carryCents: statement.feeCreditCarryCents,
              estimated: false,
              pendingEvidence: false,
            },
          ]
        : []),
    ]);
  }
  const canAct = configured && !shop.isDemo;
  const canCancel = standing.hasSubscription && standing.nextChargeAt !== null;
  // Which button, decided on the row as the actions decide it: a subscription
  // that has not ended — even one whose status Stripe has not sent yet — is
  // managed in the Portal, never added to.
  const live = holdsLiveSubscription(row);
  // Back from Checkout before its webhook, or linked with no status yet: say
  // Stripe is still confirming instead of offering the card button again.
  const awaitingStripe =
    canAct &&
    ((notice === "card-added" && !standing.hasSubscription) ||
      (row?.stripeSubscriptionId != null && row.stripeStatus === null));

  return (
    <main className={settingsPaneClass()}>
      <FlashParams params={["notice"]} />
      <ShopPageHeader eyebrow={t("settings.main.eyebrow")} title={t("billing.title")} />
      {banner ? <StaffNoticeBanner tone={banner.tone}>{banner.text}</StaffNoticeBanner> : null}

      <SectionCard
        padding="lg"
        title={t("billing.plan.heading")}
        description={description}
        actions={shop.isDemo ? null : badge}
      >
        <p className="text-base">
          {percentPlan
            ? t("billing.plan.percentPrice", planCopyParams(terms, locale))
            : t("billing.plan.price", { price: planMoney(terms.monthlyCents, locale) })}
        </p>
        {percentFacts.length > 0 ? (
          <div className="mt-4 space-y-3">
            {percentFacts
              .filter((fact) => fact.estimated)
              .map((fact) => (
                <p key={`summary-${fact.currency}`} className="text-lg font-medium">
                  {t("billing.plan.thisMonthSummary", {
                    fee: formatMoneyCents(fact.feeCents, fact.currency, locale),
                    percent: planCopyParams({ ...terms, basisPoints: fact.basisPoints }, locale)
                      .percent,
                    volume: formatMoneyCents(fact.volumeCents, fact.currency, locale),
                  })}
                </p>
              ))}
            <details className="text-sm">
              <summary className="cursor-pointer text-muted">
                {t("billing.plan.whatCounts")}
              </summary>
              <ul className="mt-2 list-disc space-y-1 ps-5 text-muted">
                <li>{t("billing.plan.counts.recorded")}</li>
                <li>{t("billing.plan.counts.unpaid")}</li>
                <li>{t("billing.plan.counts.excluded")}</li>
              </ul>
            </details>
            {percentFacts.map((fact) => (
              <div key={`${fact.heading}-${fact.currency}`}>
                <p className="font-medium">
                  {fact.heading} · {fact.currency.toUpperCase()}
                </p>
                <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
                  <dt className="text-muted">{t("billing.plan.volume")}</dt>
                  <dd>{formatMoneyCents(fact.volumeCents, fact.currency, locale)}</dd>
                  <dt className="text-muted">{t("billing.plan.rate")}</dt>
                  <dd>
                    {planCopyParams({ ...terms, basisPoints: fact.basisPoints }, locale).percent}
                  </dd>
                  {fact.refundCreditCents !== 0 ? (
                    <>
                      <dt className="text-muted">{t("billing.plan.refundCredit")}</dt>
                      <dd>{formatMoneyCents(fact.refundCreditCents, fact.currency, locale)}</dd>
                    </>
                  ) : null}
                  <dt className="text-muted">
                    {t(fact.estimated ? "billing.plan.estimatedFee" : "billing.plan.fee")}
                  </dt>
                  <dd>{formatMoneyCents(fact.feeCents, fact.currency, locale)}</dd>
                  {fact.carryCents > 0 ? (
                    <>
                      <dt className="text-muted">{t("billing.plan.creditCarried")}</dt>
                      <dd>{formatMoneyCents(fact.carryCents, fact.currency, locale)}</dd>
                    </>
                  ) : null}
                </dl>
                {fact.pendingEvidence ? (
                  <p className="mt-1 text-sm text-muted">{t("billing.plan.pendingEvidence")}</p>
                ) : null}
                {fact.currency !== "usd" ? (
                  <p className="mt-1 text-sm text-muted">
                    {t("billing.plan.currencyNotConfigured")}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
        ) : null}
        {dateFact && !shop.isDemo ? (
          <dl className="mt-3 text-sm">
            <dt className="text-muted">{dateFact.label}</dt>
            <dd>{dateFact.value}</dd>
          </dl>
        ) : null}

        {standing.status === "past_due" ? (
          <p className="mt-4 text-sm text-danger">{t("billing.pastDue")}</p>
        ) : null}

        {awaitingStripe ? <p className="mt-6 text-sm text-muted">{t("billing.waiting")}</p> : null}

        {canAct && !awaitingStripe && !live ? (
          <form action={startBillingCheckoutAction} className="mt-6 space-y-2">
            {standing.freeUntil ? (
              <p className="text-sm text-muted">
                {t("billing.addCard.firstCharge", { date: date(standing.freeUntil) })}
              </p>
            ) : null}
            <SubmitButton pendingLabel={t("billing.addCard.pending")} className={buttonClass()}>
              {t("billing.addCard.submit")}
            </SubmitButton>
          </form>
        ) : null}

        {canAct && !awaitingStripe && live ? (
          <div className="mt-6 space-y-3">
            <p className="text-sm text-muted">{t("billing.invoices")}</p>
            <div className="flex flex-wrap gap-3">
              <form action={openBillingPortalAction}>
                <input type="hidden" name="intent" value="manage" />
                <SubmitButton
                  pendingLabel={t("billing.manage.pending")}
                  className={buttonClass({ variant: "secondary" })}
                >
                  {t("billing.manage.submit")}
                </SubmitButton>
              </form>
              {canCancel ? (
                <form action={openBillingPortalAction}>
                  <input type="hidden" name="intent" value="cancel" />
                  <SubmitButton
                    pendingLabel={t("billing.cancel.pending")}
                    className={buttonClass({ variant: "secondary" })}
                  >
                    {t("billing.cancel.submit")}
                  </SubmitButton>
                </form>
              ) : null}
            </div>
          </div>
        ) : null}
      </SectionCard>
    </main>
  );
}
