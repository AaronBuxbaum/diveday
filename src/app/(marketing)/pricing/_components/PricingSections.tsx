import Link from "next/link";
import { Eyebrow } from "@/app/_components/Eyebrow";
import { FunnelCtas } from "@/app/_components/FunnelCtas";
import { MarginNotes } from "@/components/MarketingSections";
import { buttonClass } from "@/components/ui/button";
import { BANNER_TITLE_CLASS, DISPLAY_TITLE_CLASS } from "@/components/ui/typography";
import { FEE_ASSUMPTIONS } from "@/features/money/fee-comparison";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import { earlyAccessPrice } from "@/lib/public-site/marketing";
import { getMigrationGuide } from "@/lib/public-site/migration-guides";
import { formatMoneyScanned } from "@/lib/time/format";
import { DEFAULT_TIMEZONE } from "@/lib/time/timezones";
import { offerFigure, type PricingFaqRow } from "../faq";
import { FeeComparison } from "./FeeComparison";

/** The marketing shell's container, the nav's and the footer's: one left edge (B12). */
const CONTAINER = "mx-auto w-full max-w-7xl px-6";

type SectionProps = { locale: DiverLocale; offer: PlanTerms; t: DiverTranslator };

export function PricingHero({ locale, offer, t }: SectionProps) {
  const { figure, cadence } = offerFigure(t, offer, locale);
  return (
    <section className="border-b border-border">
      <div className={`${CONTAINER} pt-20 pb-16 lg:pt-28 lg:pb-20`}>
        <Eyebrow>
          {t(earlyAccessPrice.nameKey)}{" "}
          <span aria-hidden="true" className="mx-1 text-border-strong">
            ·
          </span>{" "}
          {t("marketing.pricing.earlyAccessBadge")}
        </Eyebrow>
        <h1 className={`mt-5 ${DISPLAY_TITLE_CLASS} sm:text-5xl`}>
          {t("marketing.pricing.heroTitle")}
        </h1>
        <p className="mt-10 text-7xl leading-none font-semibold tracking-[-0.06em] sm:text-8xl">
          {figure}
        </p>
        <p className="mt-4 text-base text-muted">{cadence}</p>
        {/* The one-year lock, under the figure it is about (H-20260724-public-founding-shop-price). It
            names its subject so a burned reader cannot read "I am" into
            it. */}
        <p className="mt-2 text-sm leading-6 text-pretty text-muted">
          {t("marketing.pricing.lockNote")}
        </p>

        <FunnelCtas locale={locale} source="pricing" footnotes={{}} className="mt-10" />
      </div>
    </section>
  );
}

/**
 * The comparison against FareHarbor, counted the same way, software fee plus card processing, off
 * `src/features/money/fee-comparison.ts`.
 */
export function PricingCompare({ locale, offer, t }: SectionProps) {
  const fareHarborGuide = getMigrationGuide("fareharbor");
  return (
    <section className="border-b border-border" aria-labelledby="compare-fees">
      <div className={`${CONTAINER} py-16 lg:py-24`}>
        <h2 id="compare-fees" className={`${BANNER_TITLE_CLASS} sm:text-4xl`}>
          {t("marketing.pricing.compare.title")}
        </h2>
        <p className="mt-4 max-w-2xl leading-7 text-muted">{t("marketing.pricing.compare.lede")}</p>
        <DiverIntlProvider
          locale={locale}
          timeZone={DEFAULT_TIMEZONE}
          namespaces={["marketing.pricing.compare"]}
        >
          <FeeComparison
            locale={locale}
            diveDay={offer}
            fareHarborName={fareHarborGuide?.competitor ?? "FareHarbor"}
          />
        </DiverIntlProvider>
        <details className="mt-5 max-w-3xl text-sm">
          <summary className="cursor-pointer font-medium">
            {t("marketing.pricing.compare.assumptionsTitle")}
          </summary>
          <p className="mt-2 text-xs leading-5 text-muted">
            {t("marketing.pricing.compare.assumptions", {
              sale: formatMoneyScanned(FEE_ASSUMPTIONS.averageSaleCents, "usd", locale),
            })}
          </p>
        </details>
        {fareHarborGuide ? (
          <Link
            href={`/switching/${fareHarborGuide.slug}`}
            className={buttonClass({
              variant: "link",
              arrow: true,
              flush: true,
              className: "mt-4 text-start",
            })}
          >
            {t("marketing.pricing.compare.guideLink", {
              competitor: fareHarborGuide.competitor,
            })}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

export function PricingNotes({ locale, offer, t }: SectionProps) {
  const { params } = offerFigure(t, offer, locale);
  return (
    <section className="border-b border-border" aria-label={t("marketing.pricing.notes.title")}>
      <div className={`${CONTAINER} py-12 lg:py-16`}>
        <div className="max-w-2xl">
          <Eyebrow as="h2">{t("marketing.pricing.notes.title")}</Eyebrow>
          <MarginNotes
            className="mt-4"
            notes={[
              t("marketing.pricing.notes.note1"),
              t("marketing.pricing.notes.note2"),
              ...earlyAccessPrice.includedKeys.map((key) => t(key)),
              // The try-it-on-one-trip line: its fee comes from the configured offer, never a
              // figure in the bundle (ADR 20261124-free-shops-no-trial).
              t("marketing.pricing.priceNote", params),
            ]}
          />
          <Link
            href="/product"
            className={buttonClass({
              variant: "link",
              arrow: true,
              flush: true,
              className: "mt-4",
            })}
          >
            {t("marketing.pricing.seeFullList")}
          </Link>
        </div>
      </div>
    </section>
  );
}

export function PricingFaq({ faq, t }: { faq: readonly PricingFaqRow[]; t: DiverTranslator }) {
  return (
    <section className={`${CONTAINER} py-16 lg:py-24`}>
      <h2 className={`${BANNER_TITLE_CLASS} sm:text-4xl`}>{t("marketing.pricing.faqTitle")}</h2>
      <div className="mt-10 grid gap-x-14 gap-y-10 md:grid-cols-2">
        {faq.map((item) => (
          <article key={item.question}>
            <h3 className="font-semibold leading-6">{item.question}</h3>
            <p className="mt-2 leading-7 text-muted">{item.answer}</p>
            {item.link ? (
              <Link
                href={item.link.href}
                className={buttonClass({
                  variant: "link",
                  arrow: true,
                  flush: true,
                  className: "mt-1 text-start",
                })}
              >
                {item.link.label}
              </Link>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
