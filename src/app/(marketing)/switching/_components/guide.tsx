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
 * The one switching-guide composition, shared by the incumbent guides
 * (`/switching/[competitor]`) and the spreadsheet guide
 * (`/switching/spreadsheet`). Both pages used to be ~500-line siblings of the
 * same nine card-grid sections; these pieces are the guided path that replaced
 * them. The current order is the outcome and demo → concrete crew workflow →
 * honest fit comparison → move rail and source-specific scope → personal help.
 *
 * Everything here renders inside a `"use cache"` page body, so nothing reads
 * request state: `locale` arrives as a prop, and the session-scoped import
 * deep-link arrives as a pass-through `importCta` slot (see each page's cache
 * comment). Copy is resolved by the caller or through `diverTranslator` —
 * strings never live here.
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
 * **The box of every eyebrow-and-prose band on a guide**: "you are here", the
 * move rail, the coexist and website bands, the closing band — 64px above and
 * below its words on a phone and 80 from `lg`, the same as
 * `SwitchingConcierge`. One string, because the hand copies drifted: "you are
 * here" was `py-14`, so on a phone the rules either side of it sat 56px from
 * its words against the 64 of every band around it (K-518). The hero (`py-24`
 * from `lg`) is deliberately a different size.
 */
export const GUIDE_BAND_CLASS = "mx-auto max-w-4xl px-6 py-16 lg:py-20";

/**
 * **The lede under a band's heading** — the move rail's, the coexist band's,
 * the website band's. One step from heading to lede: the move rail's was
 * `mt-4` where the other two were `mt-5`, a 4px step between bands of one
 * kind at every width (K-495).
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
        {/* A 44px target on a line the 14px text's own 20px tall: the target
            bleeds 12px above and below, into the hero's padding and the
            eyebrow's `mt-6`, and the hero keeps its rhythm (K-192). */}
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

        {/* The buyer's first door out of the page. Deliberately NOT the
            session-scoped `importCta` slot: that one deep-links a signed-in
            owner into their own shop's importer and is correct to disappear
            for the signed-out shopper this section is written for. */}
        <div className="mt-8">
          <FunnelCtas locale={locale} source={source} footnotes={{ offer }} />
        </div>
        <p className="mt-3 text-sm text-muted">{t("switching.common.heroCtaNote")}</p>
      </div>
    </section>
  );
}

/**
 * The "you are here" step: the guide's own honest read of what the shop is
 * running today. Every other step on the path is announced — the coexist
 * section by its eyebrow, the mechanics by a marker — and this one
 * was four unlabelled paragraphs, so a skimmer met a wall of body text with
 * nothing telling them what it was for.
 *
 * **Full-bleed and ruled below**, as the hero is. On the leave-it guides and
 * the spreadsheet guide the demo card follows directly, and with no rule
 * between them this band's bottom padding and the card's top padding stacked:
 * 144px above the card at 1280 (169 on the spreadsheet guide) against 64
 * below it. Ruled, the card sits 64 | card | 64 between rules on every guide
 * (K-204); the coexist band after it is ruled below only, so no guide draws
 * two hairlines together.
 */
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
 * A two-column list divided by hairlines — the shape for "what changes":
 * the coexist guides' dive-day jobs and the spreadsheet guide's wedge. Six
 * bordered cards said "brochure"; six ruled entries read as one list of facts.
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
 * "How the move works" — the one section that holds the whole mechanical
 * path as a rail of phases. This replaces the three separate
 * "Step 1 / Step 2 / Step 3" mega-sections whose identical dress made the move read as seven screens of process.
 *
 * `moveIntro` carries the concierge in its second sentence, and that is the
 * point of this section's opening line, so help never arrives after the homework
 * third diagnosis, "help arrives after the homework"): the free, personal,
 * authorized offer to do the move *for* a shop sat about 80% down every guide,
 * below the rail that makes switching look like a project. The reader who is
 * about to decide whether they can face this now meets the alternative in the
 * same breath as the work. The full offer — bidirectional, with the inbox to
 * write to — still stands below in {@link SwitchingConcierge} on every
 * switching page; this is the compressed form, the same shape
 * the shared mid-season answer uses for the cutover steps.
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

/**
 * The closing band: title, one line, the CTA pair, and the way back to the hub.
 * `max-w-4xl` like every other section — it used to be `max-w-7xl`, so the
 * last thing on the page was also the one thing that started at a different
 * left edge from everything above it.
 *
 * **Full-bleed and ruled on top**, the shape `MovePath` and `SourcesFootnote`
 * have. It always follows `SwitchingConcierge`, another `py-16 lg:py-20` box,
 * and with no rule between them the two paddings stacked into 164px of nothing
 * under the concierge panel (135 at 390) where every other join on the page is
 * 80 | rule | 80 (K-200).
 */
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
      {/* `sm:shrink-0` on the action column: at `max-w-4xl` the prose was
          taking the width it wanted and squeezing the buttons until "Try the
          live demo" and the second door both broke across two lines
          mid-phrase. `w-full` below `sm`: the band is `items-start` there, so
          without it the column shrank to its widest door and the pair's
          full-width doors with it (169px at 390, where every other primary on
          the page spans the column). */}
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
        {/* Each link is a 44px target, and the targets are the list's rhythm:
            no gap on top of them (K-192). */}
        <ul className="mt-3 flex flex-col text-sm text-muted">
          {sources.map((source) => (
            <li key={source.url}>
              <a
                href={source.url}
                target="_blank"
                rel="noreferrer nofollow"
                className={`${tapTargetLinkClass} hover:text-foreground hover:underline`}
              >
                {/* A no-break space: the arrow wraps with the last word, never alone
                    on a line of its own (K-232). */}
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
