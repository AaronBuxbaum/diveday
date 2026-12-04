import Link from "next/link";
import type { ReactNode } from "react";
import { ScrollToHash } from "@/components/ScrollToHash";
import { buttonClass } from "@/components/ui/button";
import { DisclosureRow } from "@/components/ui/disclosure";
import { groupLabelClass } from "@/components/ui/group-label";
import { BANNER_TITLE_CLASS, ITEM_TITLE_CLASS, LEAD_TITLE_CLASS } from "@/components/ui/typography";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { fullShopExport } from "@/lib/public-site/marketing";
import { IMPORT_SCOPE_ROW_KEYS } from "@/lib/public-site/migration-guides";
import { IMPORT_HONESTY_TABLE } from "@/lib/records/import";
import { GUIDE_BAND_CLASS, GUIDE_BAND_LEDE_CLASS } from "./guide";
import { FareHarborTransferScope } from "./guide-fareharbor";
import { CALLOUT_LINK_CLASS } from "./ReplaceCallout";

export function MovePath({ locale, children }: { locale: DiverLocale; children: ReactNode }) {
  const t = diverTranslator(locale);
  return (
    <section className="border-y border-border bg-surface">
      <div className={GUIDE_BAND_CLASS}>
        <h2 className={`${BANNER_TITLE_CLASS} sm:text-4xl`}>{t("switching.common.moveTitle")}</h2>
        <p className={GUIDE_BAND_LEDE_CLASS}>{t("switching.common.moveIntro")}</p>
        <ul className="mt-12">
          {/* Inside the list, so mounting proves the id-bearing phase exists.
              A phase's `id` (see MovePhase below) is a link target reached by
              client-side `<Link>` transition — this segment's own
              `loading.tsx` skeleton has no such id, so Next's built-in hash
              scroll finds nothing on the first commit and gives up rather
              than retrying once the real phase streams in. */}
          <ScrollToHash />
          {children}
        </ul>
      </div>
    </section>
  );
}

/**
 * One phase on the move rail: a dot, a connecting line, a heading.
 *
 * `id` makes a phase a link target. A guide's move rail is the part of it
 * another page can usefully point *into* — the homepage's "Your spreadsheet,
 * column by column" promises the column table, which is the first phase of the
 * spreadsheet guide and three blocks below its hero, so without this the reader
 * lands on an argument about what a spreadsheet cannot do and reads the gap as
 * bait.
 *
 * The scroll offset that comes with it is deliberately generous — enough to
 * leave "How the move works" and its opening line on screen above the phase.
 * A reader arriving from another page has had no hero, and the marketing header
 * does not stick, so at a tight offset the whole first screen is a bare numeral,
 * a heading and a table with nothing on it naming the page or showing this is
 * step one of three. "Where am I" is a bad first beat for an owner who has been
 * burned by software before, however right the content under it is.
 */
export function MovePhase({
  id,
  title,
  intro,
  children,
}: {
  id?: string;
  title: string;
  intro?: string;
  children?: ReactNode;
}) {
  return (
    <li
      id={id}
      className={`switching-move-phase group relative pb-14 pl-14 last:pb-0 sm:pl-16 ${id ? "scroll-mt-48" : ""}`}
    >
      {/* The marker is the heading's first line: 32px, `LEAD_TITLE_CLASS`'s
          line box, at the line's top, so the two share a centre 16px down with
          no nudge. It was a 36px circle beside a `pt-1` heading, and the words
          sat 1.5–3px below its centre on every phase (K-205). The rail leaves
          from the marker's centre line (`start-4`), 8px under it. */}
      <span
        aria-hidden
        className="absolute start-0 top-0 flex size-8 items-center justify-center rounded-full border border-primary/30 bg-primary-tint"
      >
        <span className="size-2 rounded-full bg-primary" />
      </span>
      <span
        aria-hidden
        className="absolute start-4 top-10 bottom-2 w-px bg-border group-last:hidden"
      />
      <h3 className={`${LEAD_TITLE_CLASS} text-balance`}>{title}</h3>
      {intro && <p className="mt-3 max-w-2xl leading-7 text-muted">{intro}</p>}
      {children}
    </li>
  );
}

/** The steps inside a phase: title and one-line detail, in reading order, no numerals. */
export function StepList({ steps }: { steps: { title: string; detail: string }[] }) {
  return (
    <ul className="mt-6 space-y-5">
      {steps.map((step) => (
        <li key={step.title}>
          <h4 className="font-semibold leading-6">{step.title}</h4>
          <p className="mt-1 text-sm leading-6 text-muted">{step.detail}</p>
        </li>
      ))}
    </ul>
  );
}

/** A phase's honest caveats — footnotes on a rule, not another bordered box. */
export function PhaseNotes({ notes }: { notes: string[] }) {
  return (
    <ul className="mt-8 max-w-2xl space-y-2 border-l-2 border-border pl-4 text-sm leading-6 text-muted">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

/**
 * The scope phase: IMPORT_HONESTY_TABLE verbatim, grouped by outcome so the
 * shared fact ("comes across" / "stays behind") is said once per group instead
 * of thirteen times as identical chips — then the same table read the other
 * way (the exit promise, composed from `fullShopExport`'s shared keys so this
 * page, the homepage band, and the pricing FAQ can never drift apart).
 */
export function ScopePhase({
  locale,
  source,
  showPricingLink = false,
}: {
  locale: DiverLocale;
  source?: "fareharbor";
  showPricingLink?: boolean;
}) {
  const t = diverTranslator(locale);
  const groups = [
    {
      scope: "included" as const,
      label:
        source === "fareharbor"
          ? t("marketing.guides.fareharbor.transferScope.supported")
          : t("switching.common.comesAcross"),
    },
    { scope: "stays-behind" as const, label: t("switching.common.staysBehind") },
  ];
  return (
    <MovePhase
      id="scope"
      title={
        source === "fareharbor"
          ? t("marketing.guides.fareharbor.transferScope.title")
          : t("switching.common.scopeTableTitle")
      }
      intro={
        source === "fareharbor"
          ? t("marketing.guides.fareharbor.transferScope.intro")
          : t("switching.common.scopeTableDescription")
      }
    >
      {source === "fareharbor" ? (
        <FareHarborTransferScope locale={locale} />
      ) : (
        <div className="mt-6 space-y-4">
          {groups.map((group) => (
            <div key={group.scope}>
              <h4 className={groupLabelClass()}>{group.label}</h4>
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
                {IMPORT_HONESTY_TABLE.filter((row) => row.scope === group.scope).map((row) => (
                  <li key={row.id}>{t(IMPORT_SCOPE_ROW_KEYS[row.id].what)}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
      <div className="mt-6 border-y border-border">
        <DisclosureRow
          id="import-reference"
          heading={
            source === "fareharbor"
              ? t("marketing.guides.fareharbor.transferScope.reference")
              : t("switching.common.importReference")
          }
        >
          <div className="mt-8 space-y-8">
            {groups.map((group) => (
              <div key={group.scope}>
                {/* The shared fact, stated once for the group instead of as a
                chip on all thirteen rows (principles.md #9). No colour dot:
                the two words are the whole distinction, and a 6px speck of
                `--success` beside them was decoration pretending to be a
                signal. Set in the same small-caps as the hero's fact labels
                and the sources footnote, so one page has one voice for
                "this names what follows". */}
                <h4 className={groupLabelClass()}>{group.label}</h4>
                <ul className="mt-3 divide-y divide-border border-y border-border">
                  {IMPORT_HONESTY_TABLE.filter((row) => row.scope === group.scope).map((row) => (
                    <li
                      key={row.id}
                      className="grid gap-1 py-3 sm:grid-cols-[15rem_1fr] sm:items-baseline sm:gap-4"
                    >
                      <span className="font-medium text-foreground">
                        {t(IMPORT_SCOPE_ROW_KEYS[row.id].what)}
                      </span>
                      <span className="text-sm leading-6 text-muted">
                        {t(IMPORT_SCOPE_ROW_KEYS[row.id].detail)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </DisclosureRow>
      </div>

      {/* The return trip, stated where the reader is weighing the one-way
          risk. The claim itself is never re-authored here. */}
      <div className="mt-10 max-w-2xl">
        <h4 className={ITEM_TITLE_CLASS}>{t("switching.common.bothWaysTitle")}</h4>
        <p className="mt-2 text-sm leading-6 text-muted">
          {source === "fareharbor"
            ? t(fullShopExport.claimKey)
            : t("switching.common.bothWaysBody", { claim: t(fullShopExport.claimKey) })}
        </p>
        <p className="mt-2 text-sm leading-6 text-muted">{t(fullShopExport.termsKey)}</p>
        {showPricingLink && (
          <p className="mt-4 flex h-6 items-center">
            <Link href="/pricing" className={CALLOUT_LINK_CLASS}>
              {t("switching.common.seePricing")}
            </Link>
          </p>
        )}
      </div>
    </MovePhase>
  );
}

/**
 * The import phase — identical on every guide because it is one importer.
 * `importerNote` is the single place a guide tailors it (a system that exports
 * certs separately, one that holds no cards at all); `children` is the
 * session-scoped, pre-bound import CTA. It is rendered unchanged so it remains
 * a pass-through slot when this component sits in a cached page body.
 */
export function ImportPhase({
  locale,
  source,
  importerNote,
  children,
}: {
  locale: DiverLocale;
  source?: "fareharbor";
  importerNote?: ReactNode;
  children?: ReactNode;
}) {
  const t = diverTranslator(locale);
  const steps = [
    {
      title: t("switching.common.openSettingsTitle"),
      detail: t("switching.common.openSettingsBody"),
    },
    {
      title: t("switching.common.checkPreviewTitle"),
      detail: t("switching.common.checkPreviewBody"),
    },
    {
      title: t(
        source === "fareharbor"
          ? "marketing.guides.fareharbor.importStep.title"
          : "switching.common.importReadyTitle",
      ),
      detail: t(
        source === "fareharbor"
          ? "marketing.guides.fareharbor.importStep.detail"
          : "switching.common.importReadyBody",
      ),
    },
  ];
  return (
    <MovePhase
      id="import"
      title={t("switching.common.bringFileTitle")}
      intro={t("switching.common.bringFileIntro")}
    >
      <StepList steps={steps} />
      {/* The preview is drawn once on the site, on the hub (visual review
          2026-10-24, B14); every guide links to it. */}
      <Link
        href="/switching#preview"
        className={buttonClass({
          variant: "link",
          arrow: true,
          flush: true,
          className: "mt-4 text-start",
        })}
      >
        {t("switching.common.previewLink")}
      </Link>
      {importerNote && (
        <p className="mt-8 max-w-2xl rounded-panel border border-primary/30 bg-primary/5 p-5 text-sm leading-6 text-muted">
          {importerNote}
        </p>
      )}
      {children}
    </MovePhase>
  );
}
