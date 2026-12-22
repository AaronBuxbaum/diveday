import type { ReactNode } from "react";
import { groupLabelClass } from "@/components/ui/group-label";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { PersonTrailEntry } from "./person-trail";

function TrailMark({ state }: { state: PersonTrailEntry["state"] }) {
  const className =
    state === "aboard"
      ? "border-success text-success-strong"
      : state === "notBack"
        ? "border-danger text-danger"
        : "border-warning text-warning-strong";

  return (
    <span
      aria-hidden="true"
      className={`grid size-5 shrink-0 place-items-center rounded-full border ${className}`}
    >
      <svg
        viewBox="0 0 18 18"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="size-3.5"
      >
        <title>{state}</title>
        {state === "aboard" ? <path d="m4.5 9.3 2.4 2.4 5.3-5.8" /> : null}
        {state === "ashore" ? <path d="M4 9h10" /> : null}
        {state === "notBack" ? <path d="m5 5 8 8M13 5l-8 8" /> : null}
      </svg>
    </span>
  );
}

/** Today's roll-call events for one person, then how the rest of their buddy team stands. */
export function PersonToday({
  trail,
  buddy,
  t,
}: {
  trail: readonly PersonTrailEntry[];
  buddy: ReactNode;
  t: StaffTranslator;
}) {
  const todayLabel = t("manifest.personSheetToday");
  const buddyLabel = t("manifest.personSheetBuddyTeam");
  return (
    <>
      <section aria-label={todayLabel}>
        <p className={groupLabelClass()}>{todayLabel}</p>
        {trail.length > 0 ? (
          <ol className="mt-1">
            {trail.map((entry, index) => (
              <li key={`${entry.label}-${entry.detail}`}>
                <div className="flex min-h-10 items-center gap-2.5">
                  <TrailMark state={entry.state} />
                  <span className="min-w-0 flex-1 text-base">
                    <span className={entry.state === "notBack" ? "font-semibold text-danger" : ""}>
                      {entry.label}
                    </span>
                    {entry.note ? (
                      <span className="mt-0.5 block text-base text-muted">{entry.note}</span>
                    ) : null}
                  </span>
                  <span className="shrink-0 text-base text-muted tabular-nums">{entry.detail}</span>
                </div>
                {index < trail.length - 1 ? (
                  <div aria-hidden="true" className="ms-[9px] border-s border-border py-1" />
                ) : null}
              </li>
            ))}
          </ol>
        ) : (
          <p className="mt-2 text-sm text-muted">{t("manifest.personSheetNoTodayEvents")}</p>
        )}
      </section>
      {buddy ? (
        <section className="mt-4" aria-label={buddyLabel}>
          <p className={groupLabelClass()}>{buddyLabel}</p>
          <div className="mt-1">{buddy}</div>
        </section>
      ) : null}
    </>
  );
}
