import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import Link from "next/link";
import { Suspense } from "react";
import { Eyebrow } from "@/app/_components/Eyebrow";
import { FounderSignature } from "@/app/_components/FounderSignature";
import { ClosingCta, FunnelCtas } from "@/app/_components/FunnelCtas";
import { MarketingFooter, MarketingFooterFallback } from "@/components/MarketingFooter";
import { CaptainPhoneFrame } from "@/components/MarketingSections";
import { buttonClass, proseLinkClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { BANNER_TITLE_CLASS, SUB_TITLE_CLASS } from "@/components/ui/typography";
import { FOUNDER_EMAIL, FOUNDER_NAME } from "@/features/public-site/company-identity";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import type { DiverLocale } from "@/i18n/settings";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";
import { sharedLinkCard } from "@/lib/public-site/marketing";
import { switchingHref } from "@/lib/reports/funnel";

// `instant = true`: navigating here paints immediately. Every request-scoped
// read sits behind a `<Suspense>` boundary — this segment's `loading.tsx`, or
// one placed inside the page — so the frame lands without waiting on the
// request. `next build` audits the claim. See ADR 20260804-instant-navigation.
export const instant = true;

export const metadata: Metadata = {
  title: "Why DiveDay exists — DiveDay",
  description:
    "The 1998 Great Barrier Reef story behind DiveDay’s roll call, the divers who build it, what every screen is held to, and how a shop gets set up.",
  alternates: { canonical: "/about" },
  openGraph: {
    ...sharedLinkCard,
    title: "Why DiveDay exists — DiveDay",
    description:
      "The story behind DiveDay’s roll call, the divers who build it, and how a shop gets set up.",
    url: "/about",
  },
  // `summary_large_image`: the shared link card (`sharedLinkCard`, served from `/link-card`) gives
  // the large card an image to fill it — docs/product/marketing.md, Twitter-card policy.
  twitter: {
    card: "summary_large_image",
    title: "Why DiveDay exists — DiveDay",
    description:
      "The story behind DiveDay’s roll call, the divers who build it, and how a shop gets set up.",
  },
};

/**
 * The body renders **once**, in the reader's own language.
 *
 * The `<Suspense>` fallback is this segment's `loading.tsx` skeleton, never the
 * English body: React carries no DOM state across a replaced subtree, so a
 * second render swapped in would discard what a reader had done to it (ADR
 * 20260804-instant-navigation: a fallback holds shape, never interaction). The
 * nav keeps its own boundary because it reads the *session* as well as the
 * locale; the body must not wait on that.
 */
export default async function AboutPage() {
  const locale = await requestLocale();
  return (
    <div className="flex flex-1 flex-col">
      <AboutBody locale={locale} />
      <Suspense fallback={<MarketingFooterFallback />}>
        <MarketingFooter />
      </Suspense>
    </div>
  );
}

/** Cached per negotiated locale; no session-scoped content. */
async function AboutBody({ locale }: { locale: DiverLocale }) {
  "use cache";
  cacheLife("max");
  const t = diverTranslator(locale);
  // Product standards follow directly from the origin story.
  const standards = [
    {
      title: t("marketing.about.rules.survivesDock.title"),
      body: t("marketing.about.rules.survivesDock.body"),
    },
    {
      title: t("marketing.about.rules.noSilentPasses.title"),
      body: t("marketing.about.rules.noSilentPasses.body"),
    },
  ] as const;

  return (
    <main className="flex-1">
      <section className="border-b border-border">
        <div className="mx-auto grid w-full max-w-7xl gap-12 px-6 py-16 lg:grid-cols-[1fr_0.8fr] lg:items-center lg:py-24">
          <div className="max-w-2xl">
            <Eyebrow as="h1">{t("marketing.about.eyebrow")}</Eyebrow>
            <p className="mt-6 max-w-2xl text-xl leading-8 sm:text-2xl sm:leading-9">
              {t("marketing.about.heroDescription")}
            </p>
            <p className="mt-5 max-w-2xl text-lg leading-8 text-muted">
              {t("marketing.about.heroP2")}
            </p>
          </div>
          <CaptainPhoneFrame
            label={t("marketing.about.phoneFrameLabel")}
            locale={locale}
            className="mx-auto w-full max-w-xs lg:max-w-sm"
          />
        </div>
      </section>

      <section className="border-b border-border bg-surface">
        <div className="mx-auto w-full max-w-7xl px-6 py-20 lg:py-24">
          <div className="grid gap-5 lg:grid-cols-[0.9fr_1fr] lg:items-start lg:gap-10">
            <div>
              <Eyebrow>{t("marketing.about.peopleEyebrow")}</Eyebrow>
              <h2 className={`mt-4 ${BANNER_TITLE_CLASS} sm:text-4xl`}>
                {t("marketing.about.peopleTitle")}
              </h2>
            </div>
            <div className="max-w-2xl space-y-5 text-lg leading-8 text-muted">
              <p>{t("marketing.about.peopleP1")}</p>
              <p>{t("marketing.about.peopleP2")}</p>
              <p>{t("marketing.about.peopleP3")}</p>
              <p>
                {t.rich("marketing.about.peopleP4", {
                  email: (chunks) => (
                    <a className={proseLinkClass} href={`mailto:${FOUNDER_EMAIL}`}>
                      {chunks}
                    </a>
                  ),
                })}
              </p>
              <p className="pt-2">
                <span className="sr-only">{FOUNDER_NAME}</span>
                <FounderSignature className="h-auto w-64 text-foreground sm:w-72" />
                <span className="mt-2 block text-sm font-medium uppercase tracking-wide text-muted">
                  {t("marketing.about.founderRole")}
                </span>
              </p>
            </div>
          </div>
        </div>
      </section>

      <section className="mx-auto w-full max-w-7xl px-6 py-20 lg:py-24">
        <div className="max-w-2xl">
          <Eyebrow>{t("marketing.about.buildEyebrow")}</Eyebrow>
          <h2 className={`mt-4 ${BANNER_TITLE_CLASS} sm:text-4xl`}>
            {t("marketing.about.buildTitle")}
          </h2>
          <p className="mt-4 text-lg leading-8 text-muted">
            {t("marketing.about.buildDescription")}
          </p>
        </div>
        {/* `SectionCard`, so this panel is spelled the same as every other
            bordered panel in the app (one radius, one elevation) instead of a
            fifth hand-typed variant. The heading stays a call-site `h3` at the
            marketing scale rather than going through `title`: the section above
            it is `text-4xl`, and `titleAs="h3"` renders `text-base`, which
            would set the page's standards as fine print under a 36px heading.
            The card's *chrome* is shared; the marketing type scale is not the
            staff one. */}
        <div className="mt-12 grid gap-5 sm:grid-cols-2">
          {standards.map((rule) => (
            <SectionCard as="article" key={rule.title} padding="lg">
              <h3 className={SUB_TITLE_CLASS}>{rule.title}</h3>
              <p className="mt-3 leading-7 text-muted">{rule.body}</p>
            </SectionCard>
          ))}
        </div>
        <FunnelCtas locale={locale} source="about-rules" footnotes={{}} className="mt-10" />
      </section>

      <section className="border-t border-border">
        <div className="mx-auto w-full max-w-7xl px-6 py-20 lg:py-24">
          <div className="grid gap-10 lg:grid-cols-[1fr_0.9fr] lg:items-center">
            <div className="max-w-2xl">
              <Eyebrow>{t("marketing.about.workEyebrow")}</Eyebrow>
              <h2 className={`mt-4 ${BANNER_TITLE_CLASS} sm:text-4xl`}>
                {t("marketing.about.workTitle")}
              </h2>
              <p className="mt-5 text-lg leading-8 text-muted">{t("marketing.about.workP1")}</p>
              <p className="mt-4 text-lg leading-8 text-muted">{t("marketing.about.workP2")}</p>
              <div className="mt-8 flex flex-wrap gap-3">
                <Link href="/pricing" className={buttonClass({ variant: "outline" })}>
                  {t("marketing.about.seeCost")}
                </Link>
                <Link
                  href={switchingHref("/switching", "about-switching")}
                  className={buttonClass({ variant: "link", arrow: true, flush: true })}
                >
                  {t("marketing.about.switchingLink")}
                </Link>
              </div>
            </div>
            <dl className="divide-y divide-border rounded-panel border border-border bg-background">
              <div className="p-6">
                <Eyebrow as="dt">{t("marketing.about.whereLiveLabel")}</Eyebrow>
                <dd className="mt-2 flex flex-col items-start leading-7">
                  <p>{t("marketing.about.whereLiveValue")}</p>
                  <Link
                    href="/pricing#export"
                    className={buttonClass({
                      variant: "link",
                      arrow: true,
                      flush: true,
                      className: "mt-2",
                    })}
                  >
                    {t("marketing.common.recordsLink")}
                  </Link>
                </dd>
              </div>
              <div className="p-6">
                <Eyebrow as="dt">{t("marketing.about.whoAnswersLabel")}</Eyebrow>
                <dd className="mt-2 leading-7">
                  {t("marketing.about.whoAnswersValue", { email: SUPPORT_EMAIL })}
                </dd>
              </div>
            </dl>
          </div>
        </div>
      </section>

      <ClosingCta
        locale={locale}
        source="about-closing"
        title={t("marketing.about.closingTitle")}
      />
    </main>
  );
}
