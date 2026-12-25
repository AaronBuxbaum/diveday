import Link from "next/link";
import type { ComponentProps } from "react";
import { FunnelCtas } from "@/app/_components/FunnelCtas";
import { DiveDayIcon } from "@/components/DiveDayIcon";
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
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import {
  type FeaturePageKey,
  type FeaturePageSlug,
  featurePagePath,
  type getFeaturePage,
  relatedFeaturePages,
} from "@/lib/public-site/feature-pages";
import { capabilityGroup } from "@/lib/public-site/marketing";
import { featureSource } from "@/lib/reports/funnel";
import { FeatureScreen } from "./FeatureScreen";
import { IncludedList } from "./IncludedList";

type FeaturePage = NonNullable<ReturnType<typeof getFeaturePage>>;

export function FeatureHero({
  page,
  notes,
  locale,
  t,
}: {
  page: FeaturePage;
  notes: string[];
  locale: DiverLocale;
  t: DiverTranslator;
}) {
  const { key } = page;
  return (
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
                {t(`marketing.featurePages.${key}.name`)}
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
  );
}

type Scene = ComponentProps<typeof MarketingIllustration>["scene"];

/**
 * Only pages about arrival, learning or gear handover get an editorial scene. Keep the
 * product hub, safety/legal pages and the owner's About narrative unchanged.
 */
const SCENES: Partial<Record<FeaturePageSlug, Scene>> = {
  "online-booking": "harbor",
  website: "harbor",
  courses: "classroom",
  "rental-gear": "gear-handover",
};

export function FeatureSteps({
  slug,
  steps,
  locale,
  t,
}: {
  slug: FeaturePageSlug;
  steps: readonly { title: string; body: string }[];
  locale: DiverLocale;
  t: DiverTranslator;
}) {
  const scene = SCENES[slug];
  return (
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
  );
}

export function FeatureIncluded({
  featureKey,
  t,
}: {
  featureKey: FeaturePageKey;
  t: DiverTranslator;
}) {
  const included = capabilityGroup(featureKey);
  return (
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
  );
}

export function FeatureQuestions({
  questions,
  t,
}: {
  questions: readonly { q: string; a: string }[];
  t: DiverTranslator;
}) {
  return (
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
  );
}

export function FeatureRelated({ page, t }: { page: FeaturePage; t: DiverTranslator }) {
  return (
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
            {relatedFeaturePages(page).map((other) => (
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
  );
}
