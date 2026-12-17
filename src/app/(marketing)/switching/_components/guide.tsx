import Link from "next/link";
import type { ReactNode } from "react";
import { Eyebrow } from "@/app/_components/Eyebrow";
import { FunnelCtas } from "@/app/_components/FunnelCtas";
import { ARROW_LINK_CLASS, buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { groupLabelClass } from "@/components/ui/group-label";
import { DISPLAY_TITLE_CLASS, LEAD_TITLE_CLASS } from "@/components/ui/typography";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import type { PlanTerms } from "@/lib/money/billing/pricing-plans";
import type { FunnelSource } from "@/lib/reports/funnel";

/**
 * The one switching-guide composition, shared by the incumbent guides (`/switching/[competitor]`)
 * and the spreadsheet guide (`/switching/spreadsheet`).
 */

/*
 * The boxes the hero and the "you are here" band are built from, each spelled
 * once and shared with {@link GuideBodySkeleton}, so the skeleton cannot draw a
 * different box from the one that replaces it.
 */
export const HERO_BOX_CLASS = "mx-auto max-w-4xl px-6 py-16 lg:py-24";
export const CONTEXT_PARAGRAPHS_CLASS = "mt-5 max-w-2xl space-y-5";
export const DIVIDED_LIST_CLASS = "mt-8 grid gap-x-10 sm:grid-cols-2";
export const DIVIDED_ITEM_CLASS = "border-t border-border py-5";

/**
 * **The box of every eyebrow-and-prose band on a guide**: "you are here", the move rail, the
 * coexist and website bands, the closing band — 64px above and below its words on a phone and 80
 * from `lg`, the same as `SwitchingConcierge`.
 */
export const GUIDE_BAND_CLASS = "mx-auto max-w-4xl px-6 py-16 lg:py-20";

/**
 * **The lede under a band's heading** — the move rail's, the coexist band's, the website band's.
 */
export const GUIDE_BAND_LEDE_CLASS = "mt-5 max-w-2xl text-lg leading-8 text-muted";

/**
 * The guide hero: back link, eyebrow, headline, lede, the buyer's first door
 * out — with the demo terms and configured offer beside it.
 */
export function GuideHero({
  locale,
  source,
  eyebrow,
  title,
  lede,
  offer,
}: {
  locale: DiverLocale;
  source: FunnelSource;
  eyebrow: string;
  title: string;
  lede: string;
  offer: PlanTerms;
}) {
  const t = diverTranslator(locale);
  return (
    <section className="border-b border-border">
      <div className={HERO_BOX_CLASS}>
        <p className="flex h-5 items-center">
          <Link
            href="/switching"
            className={`${tapTargetLinkClass} text-sm font-medium text-primary hover:underline`}
          >
            {t("switching.common.backToGuides")}
          </Link>
        </p>
        <Eyebrow className="mt-6">{eyebrow}</Eyebrow>
        <h1 className={`mt-4 ${DISPLAY_TITLE_CLASS} sm:text-5xl`}>{title}</h1>
        <p className="mt-6 max-w-2xl text-lg leading-8 text-muted">{lede}</p>

        <div className="mt-8">
          <FunnelCtas locale={locale} source={source} footnotes={{ offer }} />
        </div>
        <p className="mt-3 text-sm text-muted">{t("switching.common.heroCtaNote")}</p>
      </div>
    </section>
  );
}

/** The "you are here" step: the guide's own honest read of what the shop is running today. */
export function GuideContext({
  locale,
  paragraphs,
  children,
}: {
  locale: DiverLocale;
  paragraphs: string[];
  /** Anything the last paragraph leads into — the spreadsheet guide's wedge list. */
  children?: ReactNode;
}) {
  const t = diverTranslator(locale);
  return (
    <section className="border-b border-border">
      <div className={GUIDE_BAND_CLASS}>
        <Eyebrow>{t("switching.common.contextEyebrow")}</Eyebrow>
        <div className={CONTEXT_PARAGRAPHS_CLASS}>
          {paragraphs.map((paragraph) => (
            <p key={paragraph} className="text-lg leading-8 text-muted">
              {paragraph}
            </p>
          ))}
        </div>
        {children}
      </div>
    </section>
  );
}

/**
 * A two-column list divided by hairlines — the shape for "what changes": the coexist guides'
 * dive-day jobs and the spreadsheet guide's wedge.
 */
export function DividedList({ items }: { items: { title: string; detail: string }[] }) {
  return (
    <ul className={DIVIDED_LIST_CLASS}>
      {items.map((item) => (
        <li key={item.title} className={DIVIDED_ITEM_CLASS}>
          <h3 className="font-semibold leading-6">{item.title}</h3>
          <p className="mt-1.5 text-sm leading-6 text-muted">{item.detail}</p>
        </li>
      ))}
    </ul>
  );
}

/**
 * "How the move works" — the one section that holds the whole mechanical path as a rail of phases.
 */
export function GuideContents({
  locale,
  spreadsheet = false,
}: {
  locale: DiverLocale;
  spreadsheet?: boolean;
}) {
  const t = diverTranslator(locale);
  const links = [
    { id: "dive-day", label: t("switching.common.proofLink") },
    {
      id: spreadsheet ? "columns" : "export",
      label: t(spreadsheet ? "switching.common.fieldReference" : "switching.common.exportFile"),
    },
    { id: "scope", label: t("switching.common.scopeTableTitle") },
    { id: "import", label: t("switching.common.bringFileTitle") },
    ...(!spreadsheet ? [{ id: "cutover", label: t("switching.common.cutoverLink") }] : []),
  ];
  return (
    <nav aria-label={t("switching.common.contents")} className="mx-auto max-w-4xl px-6 py-6">
      <ul className="flex flex-wrap gap-x-6">
        {links.map((link) => (
          <li key={link.id}>
            <a href={`#${link.id}`} className={buttonClass({ variant: "link", flush: true })}>
              {link.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The closing band: title, one line, the CTA pair, and the way back to the hub. */
export function ClosingCta({
  locale,
  source,
  title,
  body,
  backLabel,
}: {
  locale: DiverLocale;
  source: FunnelSource;
  title: string;
  body: string;
  backLabel: string;
}) {
  return (
    <section className="border-t border-border">
      <div
        className={`${GUIDE_BAND_CLASS} flex flex-col items-start justify-between gap-6 sm:flex-row sm:items-center`}
      >
        <div className="max-w-md">
          <h2 className={`${LEAD_TITLE_CLASS} text-balance`}>{title}</h2>
          <p className="mt-2 max-w-xl text-muted">{body}</p>
        </div>
        <div className="flex w-full flex-col items-stretch gap-3 sm:w-auto sm:shrink-0 sm:items-end">
          <FunnelCtas locale={locale} source={source} setUp={false} />
          <Link
            href="/switching"
            className={`${tapTargetLinkClass} text-sm font-medium text-primary hover:underline ${ARROW_LINK_CLASS}`}
          >
            {backLabel}
          </Link>
        </div>
      </div>
    </section>
  );
}

/** The cited-sources footnote every incumbent guide carries (claims policy). */
export function SourcesFootnote({
  locale,
  sources,
}: {
  locale: DiverLocale;
  sources: { label: string; url: string }[];
}) {
  const t = diverTranslator(locale);
  return (
    <section className="border-t border-border">
      <div className="mx-auto max-w-4xl px-6 py-8">
        <h2 className={groupLabelClass()}>{t("switching.competitor.sources")}</h2>
        <ul className="mt-3 flex flex-col text-sm text-muted">
          {sources.map((source) => (
            <li key={source.url}>
              <a
                href={source.url}
                target="_blank"
                rel="noreferrer nofollow"
                className={`${tapTargetLinkClass} hover:text-foreground hover:underline`}
              >
                {source.label}
                {"\u00A0"}↗
              </a>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
