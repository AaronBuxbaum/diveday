import Image from "next/image";
import type { CSSProperties } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { DiveProfileChart } from "@/components/DiveProfileChart";
import { RollCallMark } from "@/components/RollCallMark";
import { ROLL_CALL_ROW_TONE, rollCallRuleClass } from "@/components/row-tones";
import { groupLabelClass } from "@/components/ui/group-label";
import { LedgerRow } from "@/components/ui/ledger";
import { ReadinessBar } from "@/components/ui/ProgressBar";
import { StatusMark } from "@/components/ui/StatusMark";
import { FIGURE_INLINE_CLASS, ITEM_TITLE_CLASS, SUB_TITLE_CLASS } from "@/components/ui/typography";
import { WalkCursor, WalkScroll, WalkTyped } from "@/components/WalkTyped";
import { marineLifeCard } from "@/i18n/marine-life-labels";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import {
  FEET_PER_METER,
  PROFILE_AVG_METERS,
  PROFILE_MAX_METERS,
  PROFILE_MINUTES,
  SAMPLE_PROFILE,
} from "@/lib/after-the-dive/dive-profile-sample";
import { STAGE_WORD_KEYS } from "@/lib/trips/trip-stages";

/** Fallbacks take `locale` as a prop: they render inside `"use cache"` bodies, which cannot call `headers()`. */

/** One inset for a mock's bar and body; the roll call is a phone screen and keeps a phone's 16px. */
const MOCK_INSET_X = "px-5";
export const MOCK_BODY = `${MOCK_INSET_X} py-5`;
const PHONE_INSET_X = "px-4";
const PHONE_BODY = `${PHONE_INSET_X} py-4`;

export const MOCK_PRIMARY_BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground";

/** The mocks' secondary button, the primary's twin in the bordered material. */
export const MOCK_SECONDARY_BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-lg border border-border bg-surface text-xs font-semibold text-foreground";

export function AppBar({ label, inset = MOCK_INSET_X }: { label: string; inset?: string }) {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-x-1.5 gap-y-0.5 border-b border-border bg-surface ${inset} py-3 text-xs text-muted`}
    >
      {/* i18n-exempt: sample shop name used only in marketing mockups */}
      <span className="font-semibold tracking-wide whitespace-nowrap text-primary uppercase">
        Blue Mantis Divers
      </span>
      <span className="whitespace-nowrap">{label}</span>
    </div>
  );
}

/** One line of a mock checklist: a label that wraps without an orphan, and its done badge. */
function ChecklistRow({
  label,
  status,
  tone,
  mark = true,
}: {
  label: string;
  status: string;
  tone: string;
  /** The done-check, only on a step that is done. */
  mark?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface px-4 py-2.5">
      <span className="min-w-0 text-sm font-semibold text-pretty">{label}</span>
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium ${tone}`}
      >
        {mark ? <DiveDayIcon name="check" className="size-3" strokeWidth={2.2} /> : null} {status}
      </span>
    </div>
  );
}

/**
 * The captain's roll call, drawn small from the real parts (`RollCallMark`,
 * `ROLL_CALL_ROW_TONE`) so a retune reaches it; words are DiveDay's sample, not
 * the staff bundle's, so a marketing claim cannot move under it.
 * `afterDivePending` is one tap before `afterDive`; the tap is Priya's.
 *
 * @mirrors src/app/shop/[shopSlug]/trips/[id]/manifest/_components/HeadCount.tsx
 * @mirrors src/app/shop/[shopSlug]/trips/[id]/manifest/_components/CheckpointSwitch.tsx
 * @mirrors src/app/shop/[shopSlug]/trips/[id]/manifest/_components/DiverRollCallRow.tsx
 * @mirrors src/components/RollCallMark.tsx
 * @mirrors src/components/row-tones.ts
 */
export function CaptainRollCallFallback({
  locale,
  state = "dock",
}: {
  locale: DiverLocale;
  state?: "dock" | "afterDive" | "afterDivePending";
}) {
  const t = diverTranslator(locale);
  // i18n-exempt: sample diver names used only in marketing mockups
  const divers = ["Priya Sharma", "Tom Okafor"];
  const afterDive = state !== "dock";
  const bothBack = state === "afterDive";
  const aboard = bothBack ? 9 : state === "afterDivePending" ? 8 : 4;
  return (
    <div className="bg-background text-foreground">
      <AppBar label={t("fallback.boatLabel")} inset={PHONE_INSET_X} />
      <div className={`space-y-4 ${PHONE_BODY}`}>
        <div>
          <h3 className={ITEM_TITLE_CLASS}>{t("fallback.tripName")}</h3>
          <p className="text-xs text-muted">{t("fallback.tripTime")}</p>
        </div>
        <div className="flex items-center gap-3">
          <div className="relative size-14 shrink-0 overflow-hidden rounded-full border border-border bg-surface-sunken">
            <div
              aria-hidden="true"
              className="absolute inset-0 origin-bottom bg-shallows"
              style={{ transform: `scaleY(${aboard / 9})` }}
            />
            <span
              className={`absolute inset-0 flex items-center justify-center ${FIGURE_INLINE_CLASS}`}
            >
              {aboard}
            </span>
          </div>
          <p className="text-sm font-semibold tabular-nums">
            {t("fallback.ofTotalAboard", { total: 9 })}
          </p>
        </div>
        <div className="inline-flex rounded-lg border border-border bg-surface-sunken p-0.5">
          {[
            [t("fallback.checkpointDock"), !afterDive],
            [t("fallback.checkpointDive", { n: 1 }), afterDive],
            [t("fallback.checkpointDive", { n: 2 }), false],
          ].map(([label, current]) => (
            <span
              key={String(label)}
              className={`inline-flex min-h-8 items-center justify-center rounded-md px-3 text-xs font-semibold whitespace-nowrap ${
                current ? "bg-surface text-foreground shadow-sm" : "text-muted"
              }`}
            >
              {label}
            </span>
          ))}
        </div>
        <div>
          <h3 className="text-sm font-semibold">
            {afterDive
              ? t("fallback.afterDiveRollCallHeading", { n: 1 })
              : t("fallback.rollCallHeading")}
          </h3>
          <div className="mt-2 overflow-hidden rounded-lg border border-border">
            {divers.map((name, index) => {
              const isAboard = bothBack || index === (state === "dock" ? 0 : 1);
              return (
                <div
                  key={name}
                  className={`marketing-roll-call-row border-s-4 ${
                    isAboard ? ROLL_CALL_ROW_TONE.boarded : ROLL_CALL_ROW_TONE.awaiting
                  }`}
                >
                  <div
                    className={`flex items-center gap-2.5 py-2 ps-2.5 pe-2 ${rollCallRuleClass(index === 0)}`}
                  >
                    <span className="grid size-7 shrink-0 place-items-center rounded-md bg-surface text-xs font-semibold tabular-nums">
                      {String(index + 1).padStart(2, "0")}
                    </span>
                    <p className="min-w-0 flex-1 text-sm font-semibold">{name}</p>
                    <DiveDayIcon name="chevron-right" className="size-4 shrink-0 text-muted" />
                    <span
                      data-tap-target={isAboard ? undefined : ""}
                      data-walk-pop={isAboard && bothBack ? "" : undefined}
                      className="inline-flex rounded-full"
                    >
                      <RollCallMark state={isAboard ? "aboard" : "toCall"} />
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
          <p className="mt-1.5 text-xs text-muted">
            {t("fallback.moreOnTheList", { count: 9 - divers.length })}
          </p>
        </div>
      </div>
    </div>
  );
}

/**
 * Today, drawn small (ADR 20261001-logbook): one departure card, then two
 * "Needs you" rows. Diego's cert row stays in every state: the real list is
 * never only good news.
 *
 * @mirrors src/app/shop/[shopSlug]/_components/today/DaySpine.tsx
 * @mirrors src/app/shop/[shopSlug]/_components/today/DayStation.tsx
 * @mirrors src/app/shop/[shopSlug]/_components/today/StationRow.tsx
 */
export function FrontDeskReadinessFallback({
  locale,
  state = "unsigned",
}: {
  locale: DiverLocale;
  state?: "unsigned" | "nudged" | "ready";
}) {
  const t = diverTranslator(locale);
  const unsigned = state !== "ready";
  const nudged = state === "nudged";
  const readyCount = unsigned ? 7 : 8;
  const blockedCount = unsigned ? 2 : 1;
  // The staff chip's own word, from the staff bundle, so it cannot drift.
  const stageWord = staffTranslator(locale)(STAGE_WORD_KEYS.boarding);
  const rows = [
    {
      kind: t("fallback.kindWaiver"),
      // i18n-exempt: sample diver name used only in marketing mockups
      name: "Priya Sharma",
      detail: t("fallback.waiverPending"),
      action: unsigned ? t("fallback.nudgeWaiver") : null,
      nudged,
      gone: !unsigned,
    },
    {
      kind: t("fallback.kindCertifications"),
      // i18n-exempt: sample diver name used only in marketing mockups
      name: "Diego Alvarez",
      detail: t("fallback.certPending"),
      action: null,
      nudged: false,
      gone: false,
    },
  ];
  return (
    <div className="bg-background">
      <AppBar label={t("fallback.today")} />
      <div className={MOCK_BODY}>
        <div className="rounded-inset border border-border bg-surface p-4">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={FIGURE_INLINE_CLASS}>{t("fallback.todayStart")}</span>
            <span className="text-xs text-muted">{t("fallback.todayEnds")}</span>
            <span className="rounded-full bg-warning-tint px-2 py-0.5 text-xs font-medium text-warning-strong">
              {stageWord}
            </span>
          </p>
          <h3 className="mt-1 text-sm font-semibold">{t("fallback.tripName")}</h3>
          {/* i18n-exempt: sample site, boat and crew used only in marketing mockups */}
          <p className="text-xs text-muted">French Reef · Mantis II · Keiko Tanaka</p>
          <ReadinessBar className="mt-3" ready={readyCount} blocked={blockedCount} of={12} />
          <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums">
            <span data-walk-pop={unsigned ? undefined : ""}>
              {t("fallback.readyCount", { ready: readyCount })}
            </span>
            <span className="font-medium text-danger">
              {t("fallback.blockedCount", { count: blockedCount })}
            </span>
            <span className="text-muted">{t("fallback.spotsOpen")}</span>
          </p>
        </div>
        <p className={`mt-5 ${groupLabelClass()}`}>{t("fallback.needsYou")}</p>
        <ul className="mt-2">
          {rows.map((row) => (
            <LedgerRow
              key={row.name}
              stacked
              className={row.gone ? "walk-shrink" : ""}
              leading={<StatusMark variant="warning" size="md" className="text-warning-strong" />}
              kind={{ word: row.kind, tone: "warning" }}
              trailing={
                row.nudged ? (
                  <span
                    data-walk-pop=""
                    className="inline-flex min-h-9 items-center gap-1.5 px-3 text-xs font-semibold text-success-strong"
                  >
                    <StatusMark variant="success" size="md" />
                    {t("fallback.nudgeSent")}
                  </span>
                ) : row.action ? (
                  <button
                    type="button"
                    disabled
                    data-tap-target=""
                    className={`px-3 ${MOCK_SECONDARY_BUTTON}`}
                  >
                    {row.action}
                  </button>
                ) : undefined
              }
            >
              <p className="min-w-0 text-sm leading-snug">
                <span className="font-medium">{row.name}</span>
                <span aria-hidden="true" className="text-muted">
                  {" · "}
                </span>
                {row.detail}
                <span className="block text-xs text-muted">{t("fallback.tripLine")}</span>
              </p>
            </LedgerRow>
          ))}
        </ul>
      </div>
    </div>
  );
}

/**
 * The contacts importer's preview step in miniature; it mirrors `ImportWizard`
 * so it stays a claim rather than an illustration.
 */
export function ImportPreviewFallback({ locale }: { locale: DiverLocale }) {
  const t = diverTranslator(locale);
  const rows = [
    // i18n-exempt: sample diver names and certification levels, marketing mockup only
    { row: 1, name: "Priya Sharma", card: "Open Water", skipped: false },
    { row: 2, name: "Tom Okafor", card: "Rescue Diver", skipped: false },
    { row: 3, name: null, card: null, skipped: true },
  ];
  return (
    <div className="bg-background">
      <AppBar label={t("fallback.import.label")} />
      <div className={MOCK_BODY}>
        <p className={groupLabelClass("primary")}>{t("fallback.import.eyebrow")}</p>
        <h3 className={`mt-1 ${SUB_TITLE_CLASS}`}>{t("fallback.import.title")}</h3>
        <div className="mt-4 flex flex-wrap gap-2">
          {[
            [t("fallback.import.fieldName"), "Name"],
            [t("fallback.import.fieldEmail"), "email"],
            [t("fallback.import.fieldCard"), "CertLevel"],
            [t("fallback.import.fieldSuit"), "Suit"],
          ].map(([field, header]) => (
            <span
              key={header}
              className="inline-flex items-baseline gap-1.5 rounded-full bg-surface-sunken px-3 py-1 text-xs"
            >
              <span className="font-medium">{field}</span>
              {/* i18n-exempt: the file's own raw column headers, shown verbatim */}
              <span className="font-mono text-muted">{header}</span>
            </span>
          ))}
        </div>
        <p className="mt-3 text-xs text-warning">{t("fallback.import.ignored")}</p>
        <dl className="mt-4 grid grid-cols-[repeat(3,minmax(min-content,1fr))] gap-2">
          {[
            [t("fallback.import.statDivers"), "128"],
            [t("fallback.import.statCards"), "96"],
            [t("fallback.import.statSkipped"), "2"],
          ].map(([label, value]) => (
            <div key={label} className="rounded-lg bg-surface-sunken px-2 py-2 sm:px-3">
              <dt className="text-[10px] text-muted">{label}</dt>
              <dd className={FIGURE_INLINE_CLASS}>{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-4 overflow-hidden rounded-inset border border-border bg-surface">
          {rows.map((row) => (
            <div
              key={row.row}
              className={`flex items-center justify-between gap-3 border-b border-border px-4 py-2.5 last:border-b-0 ${
                row.skipped ? "text-muted" : ""
              }`}
            >
              <p className="flex items-center gap-2 text-sm">
                <span className="tabular-nums text-muted">{row.row}</span>
                {row.name ? (
                  <span className="font-semibold">{row.name}</span>
                ) : (
                  <span className="text-danger">{t("fallback.import.noName")}</span>
                )}
                {row.skipped ? (
                  <span className="rounded bg-danger-tint px-1.5 py-0.5 text-xs text-danger">
                    {t("fallback.import.skippedBadge")}
                  </span>
                ) : null}
              </p>
              <p className="whitespace-nowrap text-xs text-muted">
                {row.card
                  ? t("fallback.import.cardLine", { level: row.card })
                  : t("fallback.import.emptyValue")}
              </p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Settings → Data export in miniature, mirroring `settings/export/page-body.tsx`.
 * The "Not included, on purpose:" line is the point: a mock that cropped it
 * would be an illustration, not a claim (docs/product/marketing.md). No
 * `photos/` row: the real screen counts only files.
 */
export function ExportBundleFallback({ locale }: { locale: DiverLocale }) {
  const t = diverTranslator(locale);
  // Numbers, not pre-grouped strings: the ICU plural formats `#` per locale; a string renders NaN.
  const files = [
    // i18n-exempt: the bundle's own file names, shown verbatim as they arrive
    { file: "contacts.csv", note: t("fallback.export.contactsNote"), rows: 128 },
    { file: "waiver_records.csv", note: t("fallback.export.waiversNote"), rows: 412 },
    { file: "bookings.csv", note: t("fallback.export.bookingsNote"), rows: 1204 },
  ];
  return (
    <div className="bg-background">
      <AppBar label={t("fallback.export.label")} />
      <div className={MOCK_BODY}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className={groupLabelClass("primary")}>{t("fallback.export.eyebrow")}</p>
            <h3 className={`mt-1 ${SUB_TITLE_CLASS}`}>{t("fallback.export.title")}</h3>
          </div>
          <button type="button" disabled className={`shrink-0 ${MOCK_PRIMARY_BUTTON}`}>
            {t("fallback.export.download")}
          </button>
        </div>
        <div className="mt-4 overflow-hidden rounded-inset border border-border bg-surface">
          <div className="border-b border-border px-4 py-3">
            <p className="text-sm font-semibold">{t("fallback.export.bundleHeading")}</p>
            <p className="mt-0.5 text-xs text-muted">{t("fallback.export.fileCount")}</p>
          </div>
          {files.map(({ file, note, rows }) => (
            <div
              key={file}
              className="flex items-baseline justify-between gap-3 border-b border-border px-4 py-2.5 last:border-b-0"
            >
              <div className="min-w-0">
                <p className="font-mono text-sm text-foreground">{file}</p>
                <p className="mt-0.5 text-xs text-muted">{note}</p>
              </div>
              <span className="shrink-0 text-xs font-medium text-muted tabular-nums">
                {t("fallback.export.rowCount", { count: rows })}
              </span>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs leading-5 text-muted">
          <span className="font-medium text-foreground">
            {t("fallback.export.notIncludedLabel")}
          </span>{" "}
          {t("fallback.export.notIncludedText")}
        </p>
      </div>
    </div>
  );
}

/** One of the review's five stars, empty or filled (the real form's). */
function ReviewStar({ filled }: { filled: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 18 18"
      className={`size-5 ${filled ? "fill-primary stroke-primary" : "fill-none stroke-border-strong"}`}
      strokeWidth={1.25}
      strokeLinejoin="round"
      focusable="false"
    >
      <path d="M9 1.8l2.1 4.4 4.8.6-3.5 3.3.9 4.8L9 12.6l-4.3 2.3.9-4.8L2.1 6.8l4.8-.6L9 1.8z" />
    </svg>
  );
}

/** The report page as the walk draws it (scrolled in a window) or as everyone else does (all of it). */
function ScrollIf({ scroll, children }: { scroll: boolean; children: React.ReactNode }) {
  return scroll ? <WalkScroll ms={9000}>{children}</WalkScroll> : children;
}

/**
 * The keepsake a diver keeps (ADR 20260827-the-divers-thread), in the real
 * page's order. Its caller's `marketing.home.steps.recap.mockupLabel` describes
 * it, so a redraw carries that label in both locales. Every control stays
 * `disabled` (`e2e/marketing.spec.ts`).
 */
export function RecapPageFallback({
  locale,
  view = "report",
  state = "writing",
  scroll = false,
}: {
  locale: DiverLocale;
  /** `report`: the record, chart, photos and species; `review`: the crew's word and the ask. */
  view?: "report" | "review";
  /** `writing`: Priya fills the stars and taps Leave my review; `posted`: a moment after. */
  state?: "writing" | "posted";
  /** The homepage walkthrough scrolls the report page (`WalkScroll`) instead of drawing it all at once. */
  scroll?: boolean;
}) {
  const t = diverTranslator(locale);
  const posted = state === "posted";
  const writing = state === "writing";
  const seen = (["green-sea-turtle", "spotted-eagle-ray", "french-angelfish"] as const).map(
    (slug) => marineLifeCard(slug, t),
  );
  const feet = (meters: number) => `${Math.round(meters * FEET_PER_METER)} ft`;
  const deepest = feet(PROFILE_MAX_METERS);
  // i18n-exempt: sample dive figures used only in the marketing mockup
  const stats = [
    [t("fallback.recap.maxDepthLabel"), deepest],
    [t("fallback.recap.avgDepthLabel"), feet(PROFILE_AVG_METERS)],
    [t("fallback.recap.diveTimeLabel"), `${PROFILE_MINUTES} min`],
    [t("fallback.recap.waterLabel"), "81°F"],
  ] as const;
  return (
    <div className="bg-background">
      <AppBar label={t("fallback.recap.label")} />
      <div className={MOCK_BODY}>
        {view === "report" ? (
          <ScrollIf scroll={scroll}>
            <h3 className={SUB_TITLE_CLASS}>{t("fallback.recap.greeting")}</h3>
            <p className="mt-1 text-sm text-muted">{t("fallback.recap.tripLine")}</p>

            {/* The dive record: the one place the day's facts render. */}
            <div className="mt-4 rounded-inset border border-border bg-surface p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-sm font-semibold">{t("fallback.recap.recordHeading")}</h4>
                <span className="rounded-md bg-primary-tint px-2 py-0.5 text-[10px] font-semibold text-primary">
                  {t("fallback.recap.visits")}
                </span>
              </div>
              <dl className="mt-2 divide-y divide-border border-t border-border text-xs">
                {[
                  // i18n-exempt: sample boat and crew used only in the marketing mockup
                  [t("fallback.recap.boatLabel"), "Mantis II · Keiko Tanaka"],
                  // i18n-exempt: sample site used only in the marketing mockup
                  [t("fallback.recap.sitesLabel"), "French Reef"],
                ].map(([label, value]) => (
                  <div key={label} className="flex items-baseline gap-3 py-1.5">
                    <dt className="w-20 shrink-0 text-muted">{label}</dt>
                    <dd className="min-w-0 flex-1 font-medium tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <dl className="mt-2 grid grid-cols-4 gap-2 border-t border-border pt-2.5 text-xs">
                {stats.map(([label, value]) => (
                  <div key={label}>
                    <dt className="text-muted">{label}</dt>
                    <dd className="mt-0.5 text-sm font-semibold tabular-nums">{value}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-3 text-xs font-medium text-muted">
                {t("fallback.recap.depthHeading")}
              </p>
              <DiveProfileChart
                samples={SAMPLE_PROFILE}
                unit="ft"
                className="mt-1 h-auto w-full"
                labels={{
                  stop: (minutes) => t("fallback.diveProfile.stop", { minutes }),
                  max: t("fallback.diveProfile.max", { depth: deepest }),
                  minutes: t("fallback.diveProfile.minutes"),
                }}
              />
            </div>

            <p className={`mt-4 ${groupLabelClass()}`}>{t("fallback.recap.photosHeading")}</p>
            <div className="mt-2 grid grid-cols-3 grid-rows-2 gap-1.5 overflow-hidden rounded-inset">
              <Image
                src={`/dive-sites/${encodeURIComponent(
                  "US flag with diver on USS Spiegel Grove (LSD-32) wreck in 2007.jpg",
                )}`}
                alt=""
                width={1024}
                height={768}
                sizes="(max-width: 1023px) calc(100vw - 88px), 400px"
                className="col-span-2 row-span-2 h-full w-full object-cover"
              />
              <Image
                src={`/dive-sites/${encodeURIComponent("French Angelfish Molasses Reef 20080309.jpg")}`}
                alt=""
                width={1024}
                height={768}
                sizes="140px"
                className="aspect-[4/3] h-full w-full object-cover"
              />
              <Image
                src={`/dive-sites/${encodeURIComponent("Elkhorn coral 8 Molasses Reef 20080309.jpg")}`}
                alt=""
                width={1024}
                height={768}
                sizes="140px"
                className="aspect-[4/3] h-full w-full object-cover"
              />
            </div>

            {/* What she saw, from the bundled species photos (`public/marine-life`). */}
            <p className={`mt-4 ${groupLabelClass()}`}>{t("fallback.recap.seenHeading")}</p>
            <ul className="mt-2 grid grid-cols-3 gap-1.5">
              {seen.map((card) => (
                <li key={card.slug} className="min-w-0">
                  <Image
                    src={card.imageUrl}
                    alt=""
                    width={640}
                    height={480}
                    sizes="140px"
                    className="aspect-[4/3] w-full rounded-lg object-cover"
                  />
                  <p className="mt-1 truncate text-xs font-medium">{card.name}</p>
                </li>
              ))}
            </ul>
          </ScrollIf>
        ) : (
          <>
            {/* The crew's word, as a quote rather than a boxed panel. */}
            <figure>
              <blockquote className="text-sm leading-6">{t("fallback.recap.crewNote")}</blockquote>
              <figcaption className="mt-1 text-xs text-muted">
                {t("fallback.recap.crewNoteLabel")}
              </figcaption>
            </figure>

            {/* The one ask: the stars fill, she writes her review, and sends it. */}
            <div className="mt-4 rounded-inset border border-border bg-surface p-3">
              <h4 className="text-sm font-semibold">{t("fallback.recap.reviewAsk")}</h4>
              <div className="mt-2 flex gap-1" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((star) => (
                  <span key={star} className="relative inline-flex">
                    <ReviewStar filled={false} />
                    {/* Her pointer presses the fifth star 900 ms in; the stars fill one by one from it. */}
                    <span
                      data-walk-star=""
                      style={{ "--late-delay": `${950 + star * 110}ms` } as CSSProperties}
                      className="absolute inset-0"
                    >
                      <ReviewStar filled />
                    </span>
                    {star === 4 && writing ? <WalkCursor at={900} /> : null}
                  </span>
                ))}
              </div>
              <div className="mt-3 flex min-h-16 items-start rounded-lg border border-border bg-surface px-3 py-2 text-sm">
                <WalkTyped text={t("fallback.recap.reviewText")} delay={1700} />
              </div>
              {posted ? (
                <p
                  data-walk-pop=""
                  className="mt-3 flex min-h-11 items-center justify-center gap-2 rounded-lg bg-success-tint px-3 text-center text-sm font-semibold text-success-strong"
                >
                  <StatusMark variant="success" size="md" />
                  {t("fallback.recap.reviewPosted")}
                </p>
              ) : (
                <button
                  type="button"
                  disabled
                  data-tap-target={writing ? "" : undefined}
                  className={`mt-3 ${MOCK_PRIMARY_BUTTON}`}
                >
                  {t("fallback.recap.reviewSubmit")}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** The diver's trip page the night before (`/ready/[token]`), drawn small; no forecast, as the page has none. */
export function NightBeforeBriefFallback({ locale }: { locale: DiverLocale }) {
  const t = diverTranslator(locale);
  const done = "text-success-strong bg-success-tint";
  const yourTurn = "text-primary bg-primary-tint";
  return (
    <div className="bg-background">
      <AppBar label={t("fallback.nightBefore.label")} />
      <div className={MOCK_BODY}>
        <h3 className={SUB_TITLE_CLASS}>{t("fallback.tripName")}</h3>
        <p className="mt-1 text-sm text-muted">{t("fallback.nightBefore.time")}</p>
        <p className="mt-4 rounded-inset bg-surface-sunken p-3 text-sm">
          {t("fallback.nightBefore.dockLine")}
        </p>
        <div className="mt-4 space-y-2">
          <ChecklistRow
            label={t("fallback.nightBefore.waiver")}
            status={t("fallback.nightBefore.done")}
            tone={done}
          />
          <ChecklistRow
            label={t("fallback.nightBefore.cert")}
            status={t("fallback.nightBefore.done")}
            tone={done}
          />
          <ChecklistRow
            label={t("fallback.nightBefore.gear")}
            status={t("fallback.nightBefore.yourTurn")}
            tone={yourTurn}
            mark={false}
          />
        </div>
      </div>
    </div>
  );
}
