import Link from "next/link";
import { MarketingReveal } from "@/components/MarketingReveal";
import { MarketingMockup } from "@/components/MarketingSections";
import { buttonClass } from "@/components/ui/button";
import { BANNER_TITLE_CLASS, LEAD_TITLE_CLASS } from "@/components/ui/typography";
import type { WalkBeat } from "@/components/walkthrough/walk-list";
import { DiverIntlProvider } from "@/i18n/DiverIntlProvider";
import type { DiverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { featurePagePath, getFeaturePage } from "@/lib/public-site/feature-pages";
import { DEFAULT_TIMEZONE } from "@/lib/time/timezones";
import { HomeWalkthrough } from "./HomeWalkthrough";
import { HomeWalkthroughDoors } from "./HomeWalkthroughDoors";
import { STEPS, WALK_CLASSES } from "./home-steps";

export function HomeWalkSection({ locale, t }: { locale: DiverLocale; t: DiverTranslator }) {
  return (
    <MarketingReveal>
      <section className="mx-auto w-full max-w-7xl px-6 py-20 lg:py-28">
        <div className="max-w-3xl">
          <h2 className={`${BANNER_TITLE_CLASS} sm:text-4xl`}>{t("marketing.home.stepsTitle")}</h2>
        </div>

        <DiverIntlProvider
          locale={locale}
          timeZone={DEFAULT_TIMEZONE}
          namespaces={["marketing.home.walk"]}
        >
          <HomeWalkthrough
            beats={STEPS.map(
              (step): WalkBeat => ({
                step: step.id,
                frame: step.id,
                caption: t(`marketing.home.steps.${step.id}.title`),
                lead: step.lead,
                hold: step.hold,
                tapMs: step.tapMs,
              }),
            )}
          >
            <ol data-walk-list className={`mt-6 space-y-16 lg:mt-8 lg:space-y-20 ${WALK_CLASSES}`}>
              {STEPS.map((step) => (
                <WalkStep key={step.id} step={step} locale={locale} t={t} />
              ))}
            </ol>
          </HomeWalkthrough>
        </DiverIntlProvider>
        <HomeWalkthroughDoors locale={locale} />
      </section>
    </MarketingReveal>
  );
}

function WalkStep({
  step,
  locale,
  t,
}: {
  step: (typeof STEPS)[number];
  locale: DiverLocale;
  t: DiverTranslator;
}) {
  const page = step.feature ? getFeaturePage(step.feature) : undefined;
  return (
    // One list item per step, so a screen reader hears the booking as the sequence it
    // is; the step's `<h3>` names it in the outline.
    <li
      data-walk-step={step.id}
      data-walk-listed={step.listed ? "" : undefined}
      className="grid items-start gap-5 lg:grid-cols-11 lg:gap-14"
    >
      <div className="contents lg:col-span-5 lg:flex lg:flex-col">
        <h3 className={`${LEAD_TITLE_CLASS} text-balance sm:text-3xl`}>
          {t(`marketing.home.steps.${step.id}.title`)}
        </h3>
        <p className="order-2 mt-3 max-w-lg text-lg leading-7 text-muted lg:order-none">
          {t(step.note)}
        </p>
        {page ? (
          <Link
            href={featurePagePath(page.slug)}
            className={buttonClass({
              variant: "link",
              arrow: true,
              flush: true,
              className: "order-3 self-start justify-self-start text-start lg:order-none lg:mt-4",
            })}
          >
            {t("marketing.home.stepLink", {
              name: t(`marketing.featurePages.${page.key}.name`),
            })}
          </Link>
        ) : null}
      </div>
      <div className="order-1 lg:order-none lg:col-span-6">
        <div data-walk-frame={step.id} data-walk-primary="">
          <MarketingMockup label={t(step.label)}>
            <div className="grid">
              <div data-walk-before className="col-start-1 row-start-1 flex flex-col [&>*]:flex-1">
                {step.before(locale)}
              </div>
              <div data-walk-after className="col-start-1 row-start-1 flex flex-col [&>*]:flex-1">
                {step.screen(locale)}
              </div>
            </div>
          </MarketingMockup>
        </div>
      </div>
    </li>
  );
}
