import { SectionTabs } from "@/components/SectionTabs";
import type { StaffTranslator } from "@/i18n/staff-messages";

/**
 * **Schedule is one place with five views** — ADR 20261001-logbook: the week of departures, the
 * month around it, one day across every boat, the same week by who is crewing it, and the tab where
 * shifts and days away are added.
 */
const SCHEDULE_VIEWS = ["week", "month", "boats", "crew", "plan"] as const;

export type ScheduleView = (typeof SCHEDULE_VIEWS)[number];

function scheduleViewHref(shopSlug: string, view: ScheduleView, week?: string): string {
  if (view === "boats") return `/shop/${shopSlug}/schedule/boats`;
  // The month holding the week on screen.
  if (view === "month") {
    const month = week?.slice(0, 7);
    return `/shop/${shopSlug}/schedule/month${month ? `?month=${month}` : ""}`;
  }
  const path = view === "week" ? `/shop/${shopSlug}/schedule/board` : `/shop/${shopSlug}/staffing`;
  const params = [
    view === "plan" ? "view=plan" : null,
    week ? `week=${encodeURIComponent(week)}` : null,
  ].filter(Boolean);
  return params.length > 0 ? `${path}?${params.join("&")}` : path;
}

export function ScheduleViews({
  shopSlug,
  crewSchedule,
  current,
  week,
  t,
}: {
  shopSlug: string;
  /** Whether the shop keeps a crew schedule (`shops.crew_schedule_enabled`). */
  crewSchedule: boolean;
  current: ScheduleView;
  /** The week on screen, carried to the other view. */
  week?: string;
  t: StaffTranslator;
}) {
  // Without a crew schedule the crew and shifts views do not exist.
  const shown = SCHEDULE_VIEWS.filter(
    (view) => crewSchedule || (view !== "crew" && view !== "plan"),
  );
  return (
    <SectionTabs
      label={t("schedule.views.label")}
      current={current}
      tabs={shown.map((view) => ({
        id: view,
        href: scheduleViewHref(shopSlug, view, week),
        label: t(`schedule.views.${view}`),
      }))}
    />
  );
}

/** The two views as both views' `loading.tsx` draws them. */
export function ScheduleViewsSkeleton() {
  return <SectionTabs pending count={SCHEDULE_VIEWS.length} />;
}
