import { FlashParams } from "@/components/FlashParams";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { SubmitButton } from "@/components/SubmitButton";
import { Badge, type BadgeTone } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import type { ShopSurface } from "@/features/accounts/session";
import {
  billingConfigFromEnvironment,
  checkoutSale,
  percentBillingFromEnvironment,
  planCopyParams,
} from "@/features/money/billing";
import {
  getBillingPage,
  getBillingPercentMonth,
  holdsLiveSubscription,
  shopPricing,
  subscriptionSnapshot,
} from "@/features/money/billing-page";
import { pricingConfig } from "@/features/money/pricing-flags";
import { requestLocale } from "@/i18n/request";
import { type StaffMessageKey, type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { percentFeeCents } from "@/lib/money/billing/pricing-plans";
import { type BillingStatus, billableFrom, billingStanding } from "@/lib/money/billing/standing";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { formatCalendarDate, formatCalendarMonth } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { formatDateWithYear, formatMoneyCents } from "@/lib/time/format";
import { utcToWallTime } from "@/lib/time/zoned";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { settingsPaneClass } from "../_components/settings-pane";
import { billingNoticeMessages } from "../sub-page-notices";
import { openBillingPortalAction, startBillingCheckoutAction } from "./actions";

/**
 * The badge beside the plan. A shop with no card has none: that is the ordinary free state (ADR
 * 20261124-free-shops-no-trial), and the Add a card button already says it.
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
 * 20261007-subscription-billing).
 */
export async function BillingSettingsPageBody({
  surface: { db, shop },
  searchParams: { notice },
}: StaffPageBodyProps<{ shopSlug: string }, { notice?: string }>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const banner = noticeFromParam(notice, billingNoticeMessages(t));
  const { subscription: row } = await getBillingPage(db, shop.id);
  const now = nowDate();
  // Resolve the configured offer, preserving this shop’s subscription terms.
  const terms = shopPricing(row, pricingConfig());
  const percentPlan = terms.plan === "percent_of_volume";
  const billing = billingConfigFromEnvironment();
  const billingOn = billing !== null;
  // Which button, decided on the row as the actions decide it: a subscription that has not ended —
  // even one whose status Stripe has not sent yet — is managed in the Portal, never added to.
  const live = holdsLiveSubscription(row);
  const configured =
    billing !== null &&
    (live || checkoutSale(terms, billing, percentBillingFromEnvironment(), shop.currency) !== null);
  const feeCurrency = (live ? row?.subscriptionCurrency : null) ?? shop.currency;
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

  // The one date money next moves, or stops: a scheduled charge, an end the owner chose.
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

  // A shop with no card owes nothing on what it collects, so there is no
  // running month to show until a card is added.
  const percentFacts =
    percentPlan && !shop.isDemo && row?.subscribedAt
      ? await readFeeFacts(db, shop, {
          terms,
          now,
          freeTermEndsOn: row.freeTermEndsOn,
          subscribedAt: row.subscribedAt,
          locale,
          t,
        })
      : [];
  const canAct = configured && !shop.isDemo;
  const canCancel = standing.hasSubscription && standing.nextChargeAt !== null;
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
          {t(
            percentPlan ? "billing.plan.percentPrice" : "billing.plan.price",
            planCopyParams(terms, locale, feeCurrency),
          )}
        </p>
        {percentFacts.length > 0 ? (
          <PercentFees facts={percentFacts} terms={terms} locale={locale} t={t} />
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

        {canAct && !awaitingStripe && live ? <ManageBilling canCancel={canCancel} t={t} /> : null}
      </SectionCard>
    </main>
  );
}

function PercentFees({
  facts,
  terms,
  locale,
  t,
}: {
  facts: FeeFact[];
  terms: Terms;
  locale: string;
  t: StaffTranslator;
}) {
  return (
    <div className="mt-4 space-y-3">
      {facts
        .filter((fact) => fact.estimated)
        .map((fact) => (
          <p key={`summary-${fact.currency}`} className="text-lg font-medium">
            {t("billing.plan.thisMonthSummary", {
              fee: formatMoneyCents(fact.feeCents, fact.currency, locale),
              percent: planCopyParams({ ...terms, basisPoints: fact.basisPoints }, locale).percent,
              volume: formatMoneyCents(fact.volumeCents, fact.currency, locale),
            })}
          </p>
        ))}
      <details className="text-sm">
        <summary className="cursor-pointer text-muted">{t("billing.plan.whatCounts")}</summary>
        <ul className="mt-2 list-disc space-y-1 ps-5 text-muted">
          <li>{t("billing.plan.counts.recorded")}</li>
          <li>{t("billing.plan.counts.unpaid")}</li>
          <li>{t("billing.plan.counts.excluded")}</li>
        </ul>
      </details>
      {facts.map((fact) => (
        <div key={`${fact.heading}-${fact.currency}`}>
          <p className="font-medium">
            {fact.heading} · {fact.currency.toUpperCase()}
          </p>
          <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
            <dt className="text-muted">{t("billing.plan.volume")}</dt>
            <dd>{formatMoneyCents(fact.volumeCents, fact.currency, locale)}</dd>
            <dt className="text-muted">{t("billing.plan.rate")}</dt>
            <dd>{planCopyParams({ ...terms, basisPoints: fact.basisPoints }, locale).percent}</dd>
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
        </div>
      ))}
    </div>
  );
}

function ManageBilling({ canCancel, t }: { canCancel: boolean; t: StaffTranslator }) {
  return (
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
  );
}

type Terms = ReturnType<typeof shopPricing>;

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

async function readFeeFacts(
  db: ShopSurface["db"],
  shop: ShopSurface["shop"],
  {
    terms,
    now,
    freeTermEndsOn,
    subscribedAt,
    locale,
    t,
  }: {
    terms: Terms;
    now: Date;
    freeTermEndsOn: BillingRow["freeTermEndsOn"];
    subscribedAt: Date;
    locale: string;
    t: StaffTranslator;
  },
): Promise<FeeFact[]> {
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
      freeTermEndsOn: freeTermEndsOn,
      subscribedAt: subscribedAt,
    }),
  );
  return months.flatMap(({ currency, volumeCents, statement, pendingEvidence }) => [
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

type BillingRow = NonNullable<Awaited<ReturnType<typeof getBillingPage>>["subscription"]>;
