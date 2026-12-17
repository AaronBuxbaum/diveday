import { cacheLife } from "next/cache";
import Link from "next/link";
import { ClosingCta, FunnelCtas } from "@/app/_components/FunnelCtas";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { JsonLd } from "@/components/JsonLd";
import { MarketingIllustration } from "@/components/MarketingIllustration";
import { MarketingHeroMotion, MarketingReveal } from "@/components/MarketingReveal";
import { MarginNotes } from "@/components/MarketingSections";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import {
  BANNER_TITLE_CLASS,
  DISPLAY_TITLE_CLASS,
  ITEM_TITLE_CLASS,
  SUB_TITLE_CLASS,
} from "@/components/ui/typography";
import { planCopyParams } from "@/features/money/billing";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import {
  type FeaturePageKey,
  type FeaturePageSlug,
  featurePagePath,
  getFeaturePage,
  relatedFeaturePages,
} from "@/lib/public-site/feature-pages";
import { capabilityGroup, marketingFee } from "@/lib/public-site/marketing";
import { featureSource } from "@/lib/reports/funnel";
import { FeatureScreen } from "./FeatureScreen";
import { IncludedList } from "./IncludedList";

/**
 * The feature page's sentences that state the plan's terms, for the configured offer
 * (ADR 20261022-pricing-ab-test). The monthly-only offer’s are today's, word for word.
 * The percentage offer’s say its own terms, and on the payments page, where the
 * note and the first question say DiveDay takes no percentage, they say what
 * it takes and when.
 */
function featureArmCopy(t: DiverTranslator, key: FeaturePageKey, offer: PlanTerms, locale: string) {
  const params = planCopyParams(offer, locale);
  const own = {
    note3: t(`marketing.featurePages.${key}.note3`),
    faq1A: t(`marketing.featurePages.${key}.faq1A`),
  };
  if (offer.plan !== "percent_of_volume" || key !== "payments") return own;
  return {
    note3: t("marketing.featureChrome.percentArm.paymentsNote3", params),
    faq1A: t("marketing.featureChrome.percentArm.paymentsFaq1A", {
      fee: t(marketingFee.summaryKey, params),
    }),
  };
}

/**
 * **One feature page**, the same six parts for all twelve (H-20261005-public-pages-sell): what the
 * shop gets, with the screen that does it and the builder's notes under it;
 * how it works in three steps; everything in it; the questions shops ask;
 * the close; and last the pages a reader asks about next.
 *
 * The order is the order a shop owner's doubts arrive in. The headline and the
 * screen answer "does it do the thing". The steps answer "how much work
 * is it for us", the inventory answers "does it do *all* of the thing" with a
 * competitor's page open beside it, and the questions answer the feature-specific objections, before the close asks for
 * anything. The close ends the argument, and the related pages come after it
 * for the reader who is not ready yet (conversion review). The
 * demo door sits at the top and again in the close, and both open the demo on
 * the screen this page is about (`FeaturePage.demo`); the note under the first
 * says which screen and as whom, because on four pages the drawing is the
 * diver's phone and the door lands on the staff side.
 *
 * Cached per page and negotiated locale; nothing here reads the request. The
 * forms only reference `enterDemoAction`, a Server Action reference that is
 * safe to pass through `"use cache"`.
 */
export async function FeaturePageBody({
  slug,
  locale,
  offer,
}: {
  slug: FeaturePageSlug;
  locale: DiverLocale;
  /** The configured offer and its numbers (ADR 20261022-pricing-ab-test). */
  offer: PlanTerms;
}) {
  "use cache";
  cacheLife("max");
  const page = getFeaturePage(slug);
  if (!page) return null;
  const t = diverTranslator(locale);
  const key = page.key;
  const name = t(`marketing.featurePages.${key}.name`);
  const copy = featureArmCopy(t, key, offer, locale);
  const notes = [
    t(`marketing.featurePages.${key}.note1`),
    t(`marketing.featurePages.${key}.note2`),
    copy.note3,
  ];
  const steps = [
    {
      title: t(`marketing.featurePages.${key}.step1Title`),
      body: t(`marketing.featurePages.${key}.step1Body`),
    },
    {
      title: t(`marketing.featurePages.${key}.step2Title`),
      body: t(`marketing.featurePages.${key}.step2Body`),
    },
    {
      title: t(`marketing.featurePages.${key}.step3Title`),
      body: t(`marketing.featurePages.${key}.step3Body`),
    },
  ];
  const questions = [
    { q: t(`marketing.featurePages.${key}.faq1Q`), a: copy.faq1A },
    { q: t(`marketing.featurePages.${key}.faq2Q`), a: t(`marketing.featurePages.${key}.faq2A`) },
    { q: t(`marketing.featurePages.${key}.faq3Q`), a: t(`marketing.featurePages.${key}.faq3A`) },
  ];
  const included = capabilityGroup(key);
  const related = relatedFeaturePages(page);
  // Only pages about arrival, learning or gear handover get an editorial scene. Keep the
  // product hub, safety/legal pages and the owner's About narrative unchanged.
  const scene =
    slug === "online-booking" || slug === "website"
      ? "harbor"
      : slug === "courses"
        ? "classroom"
        : slug === "rental-gear"
          ? "gear-handover"
          : null;

  return (
    <main className="flex-1">
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "FAQPage",
          mainEntity: questions.map(({ q, a }) => ({
            "@type": "Question",
            name: q,
            acceptedAnswer: { "@type": "Answer", text: a },
          })),
        }}
      />

      <section className="border-b border-border">
        <div className="mx-auto grid w-full max-w-7xl grid-cols-[minmax(0,1fr)] gap-12 px-6 py-14 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:items-start lg:gap-16 lg:py-20">
          <div className="max-w-2xl lg:pt-2.5">
            <nav aria-label={t("marketing.featureChrome.breadcrumbLabel")}>
              <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <li>
                  <Link
                    href="/product"
                    className={`${tapTargetLinkClass} font-medium text-muted underline-offset-4 hover:text-foreground hover:underline`}
                  >
                    {t("marketing.featureChrome.breadcrumb")}
                  </Link>
                </li>
                <li aria-hidden="true" className="text-muted">
                  <DiveDayIcon name="chevron-right" className="size-3.5" />
                </li>
                <li aria-current="page" className="font-semibold text-primary">
                  {name}
                </li>
              </ol>
            </nav>
            <h1 className={`mt-5 ${DISPLAY_TITLE_CLASS} sm:text-5xl`}>
              {t(`marketing.featurePages.${key}.title`)}
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-8 text-muted">
              {t(`marketing.featurePages.${key}.lede`)}
            </p>
            <FunnelCtas
              locale={locale}
              source={featureSource(page.slug)}
              demo={page.demo}
              className="mt-8"
            />
            <p className="mt-3 text-sm font-medium text-muted">
              {t("marketing.featureChrome.demoNote", {
                place: t(`marketing.featurePages.${key}.demoPlace`),
              })}
            </p>
          </div>
          <MarketingHeroMotion>
            <figure className={page.screen === "rollCall" ? "mx-auto w-full max-w-sm" : "w-full"}>
              <FeatureScreen
                screen={page.screen}
                label={t(`marketing.featurePages.${key}.screenLabel`)}
                locale={locale}
              />
              <figcaption className="mt-6">
                <MarginNotes notes={notes} className="max-w-xl" />
              </figcaption>
            </figure>
          </MarketingHeroMotion>
        </div>
      </section>

      <MarketingReveal>
        <section className="bg-surface">
          <div className="mx-auto w-full max-w-7xl px-6 py-16 lg:py-20">
            <div className={scene ? "grid items-center gap-8 lg:grid-cols-2 lg:gap-14" : undefined}>
              <div>
                <h2 className={`${BANNER_TITLE_CLASS} sm:text-4xl`}>
                  {t("marketing.featureChrome.stepsTitle")}
                </h2>
                <ul
                  className={scene ? "mt-8 space-y-6" : "mt-10 grid gap-8 md:grid-cols-3 md:gap-10"}
                >
                  {steps.map((step) => (
                    <li key={step.title} className="border-t border-border pt-5">
                      <h3 className={`${ITEM_TITLE_CLASS} text-balance`}>{step.title}</h3>
                      <p className="mt-2 leading-7 text-muted">{step.body}</p>
                    </li>
                  ))}
                </ul>
              </div>
              {scene ? <MarketingIllustration scene={scene} locale={locale} /> : null}
            </div>
          </div>
        </section>
      </MarketingReveal>

      <MarketingReveal>
        <section className="mx-auto w-full max-w-7xl px-6 py-16 lg:py-20">
          <div className="grid gap-10 lg:grid-cols-[0.8fr_1.2fr] lg:gap-16">
            <div>
              <h2 className={`${BANNER_TITLE_CLASS} sm:text-4xl`}>
                {t("marketing.featureChrome.includedTitle")}
              </h2>
              <p className="mt-4 leading-7 text-muted">
                {t("marketing.featureChrome.includedPrice")}
              </p>
              <Link
                href="/pricing"
                className={buttonClass({
                  variant: "link",
                  arrow: true,
                  flush: true,
                  className: "mt-2",
                })}
              >
                {t("marketing.featureChrome.pricingLink")}
              </Link>
            </div>
            <div>
              <IncludedList
                items={included.items.map((itemKey) => t(itemKey))}
                showAllLabel={t("marketing.featureChrome.includedShowAll", {
                  count: included.items.length,
                })}
              />
            </div>
          </div>
        </section>
      </MarketingReveal>

      <MarketingReveal>
        <section className="border-t border-border">
          <div className="mx-auto grid w-full max-w-7xl gap-10 px-6 py-16 lg:grid-cols-[0.8fr_1.2fr] lg:gap-16 lg:py-20">
            <h2 className={`${BANNER_TITLE_CLASS} sm:text-4xl`}>
              {t("marketing.featureChrome.faqTitle")}
            </h2>
            <dl className="divide-y divide-border border-y border-border">
              {questions.map(({ q, a }) => (
                <div key={q} className="py-5">
                  <dt className="font-semibold text-pretty">{q}</dt>
                  <dd className="mt-2 leading-7 text-muted">{a}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>
      </MarketingReveal>

      <MarketingReveal>
        <ClosingCta
          locale={locale}
          source={featureSource(page.slug, "close")}
          title={t(`marketing.featurePages.${key}.closeTitle`)}
          demo={page.demo}
        />
      </MarketingReveal>

      <MarketingReveal>
        <section className="border-t border-border bg-surface">
          <div className="mx-auto w-full max-w-7xl px-6 py-16 lg:py-20">
            <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2">
              <h2 className={`${SUB_TITLE_CLASS} sm:text-2xl`}>
                {t("marketing.featureChrome.relatedTitle")}
              </h2>
              <Link
                href="/product"
                className={buttonClass({ variant: "link", arrow: true, flush: true })}
              >
                {t("marketing.featureChrome.allFeatures")}
              </Link>
            </div>
            <ul className="mt-8 grid gap-4 md:grid-cols-3">
              {related.map((other) => (
                <li key={other.slug}>
                  <Link
                    href={featurePagePath(other.slug)}
                    className="group flex h-full flex-col rounded-panel border border-border bg-background p-5 transition-colors hover:border-primary"
                  >
                    <span className="flex items-center justify-between gap-3">
                      <span className={ITEM_TITLE_CLASS}>
                        {t(`marketing.featurePages.${other.key}.name`)}
                      </span>
                      <DiveDayIcon
                        name="arrow-right"
                        className="size-4 shrink-0 text-muted transition-colors group-hover:text-primary"
                      />
                    </span>
                    <span className="mt-2 text-sm leading-6 text-muted">
                      {t(`marketing.featurePages.${other.key}.summary`)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </MarketingReveal>
    </main>
  );
}
