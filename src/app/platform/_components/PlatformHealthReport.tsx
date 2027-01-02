import type { ReactNode } from "react";
import { EYEBROW_CLASS } from "@/components/EyebrowBackLink";
import { SectionCard, sectionCardClass } from "@/components/ui/card";
import { StatusMark } from "@/components/ui/StatusMark";
import { BANNER_TITLE_CLASS, SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { PlatformHealth, PlatformHealthRow } from "@/features/platform/platform-health";
import type { DiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { formatDateTimeTz, formatDateWithYear } from "@/lib/time/format";
import { PlatformPages } from "./PlatformPages";

const FRAME_CLASS = "mx-auto w-full max-w-3xl px-6 py-16";
const LIST_CLASS = "divide-y divide-border px-4 sm:px-5";
const LIST_CARD = { padding: "none", className: "mt-3" } as const;
const ROW_CLASS = "flex items-start justify-between gap-4 py-3.5";

/** What `/platform` says, from readings already stored. */
export function PlatformHealthReport({
  locale,
  health,
}: {
  locale: DiverLocale;
  health: PlatformHealth;
}) {
  const t = staffTranslator(locale);
  const fine = health.red === 0;

  const state = (row: PlatformHealthRow) => {
    if (row.reason) return t(`platform.state.${row.reason}`);
    if (row.ok) return t("platform.state.ok");
    return row.count
      ? t("platform.state.open", { count: row.count })
      : t("platform.state.attention");
  };
  const line = (key: string, name: ReactNode, row: PlatformHealthRow) => (
    <li key={key} className={ROW_CLASS}>
      <span className="text-base">{name}</span>
      <span className="shrink-0 text-end text-sm">
        <span
          className={`flex items-center justify-end gap-2 ${row.ok ? "text-success-strong" : "text-danger"}`}
        >
          <StatusMark variant={row.ok ? "success" : "danger"} />
          {state(row)}
        </span>
        {row.date ? (
          <time dateTime={row.date.toISOString()} className="mt-0.5 block text-muted">
            {formatDateWithYear(row.date, locale, "UTC")}
          </time>
        ) : null}
      </span>
    </li>
  );

  return (
    <main className="flex-1">
      <div className={FRAME_CLASS}>
        <PlatformPages current="health" t={t} />
        <p className={EYEBROW_CLASS}>{t("platform.eyebrow")}</p>
        <h1 className={`mt-4 flex items-start gap-3 ${BANNER_TITLE_CLASS}`}>
          <StatusMark
            variant={fine ? "success" : "danger"}
            size="lg"
            className={`mt-1.5 ${fine ? "text-success-strong" : "text-danger"}`}
          />
          <span>{t("platform.headline", { red: health.red })}</span>
        </h1>
        <p className="mt-3 text-sm text-muted">
          {health.checkedAt
            ? t("platform.checked", { time: formatDateTimeTz(health.checkedAt, locale, "UTC") })
            : t("platform.neverChecked")}
        </p>

        <h2 className={`mt-10 ${SECTION_TITLE_CLASS}`}>{t("platform.signals")}</h2>
        <SectionCard {...LIST_CARD}>
          <ul className={LIST_CLASS}>
            {health.signals.map((row) => line(row.id, t(`platform.signal.${row.id}`), row))}
          </ul>
        </SectionCard>

        <h2 className={`mt-10 ${SECTION_TITLE_CLASS}`}>{t("platform.crons")}</h2>
        <SectionCard {...LIST_CARD}>
          <ul className={LIST_CLASS}>
            {health.crons.map((row) => line(row.name, <code>{row.name}</code>, row))}
          </ul>
        </SectionCard>
      </div>
    </main>
  );
}

export function PlatformHealthFallback() {
  const bar = "rounded bg-surface-sunken";
  return (
    <main className="flex-1 animate-pulse">
      <div className={FRAME_CLASS}>
        <div className={`mb-10 min-h-11 w-64 ${bar}`} />
        <div className={`h-lh w-32 text-sm ${bar}`} />
        <div className={`mt-4 h-lh w-3/4 ${BANNER_TITLE_CLASS} ${bar}`} />
        <div className={`mt-3 h-lh w-56 text-sm ${bar}`} />
        <div className={`mt-10 h-lh w-28 ${SECTION_TITLE_CLASS} ${bar}`} />
        <div className={sectionCardClass(LIST_CARD)}>
          <div className={LIST_CLASS}>
            {[0, 1, 2, 3, 4, 5, 6, 7].map((row) => (
              <div key={row} className={ROW_CLASS}>
                <div className={`h-lh w-40 text-base ${bar}`} />
                <div className="w-24 text-sm">
                  <div className={`h-lh ${bar}`} />
                  <div className={`mt-0.5 h-lh ${bar}`} />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
