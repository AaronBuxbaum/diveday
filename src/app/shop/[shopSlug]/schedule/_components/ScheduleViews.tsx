import { SectionTabs } from "@/components/SectionTabs";
import type { StaffTranslator } from "@/i18n/staff-messages";

/**
 * **Schedule is one place with five views** — ADR 20261001-logbook: the week of
 * departures, the month around it, one day across every boat, the same week by who is
 * crewing it, and the tab where shifts and days away are added. Staffing used to be its
 * own page with its own heading; it is the Crew view now, one tap from the
 * week it is about.
 *
 * Both views read `?week=`, so switching keeps the reader on the week they
 * were looking at. A staff component takes its words as props.
 */
const SCHEDULE_VIEWS = ["week", "month", "boats", "crew", "plan"] as const;

export type ScheduleView = (typeof SCHEDULE_VIEWS)[number];

export type ScheduleViewsCopy = { label: string } & Record<ScheduleView, string>;

/** Every view's name, in the reader's language. */
export function scheduleViewsCopy(t: StaffTranslator): ScheduleViewsCopy {
  return {
    label: t("schedule.views.label"),
    week: t("schedule.views.week"),
    month: t("schedule.views.month"),
    boats: t("schedule.views.boats"),
    crew: t("schedule.views.crew"),
    plan: t("schedule.views.plan"),
  };
}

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
  copy,
}: {
  shopSlug: string;
  /**
   * Whether the shop keeps a crew schedule (`shops.crew_schedule_enabled`).
   * Off, the crew and shifts views are not drawn.
   */
  crewSchedule: boolean;
  current: ScheduleView;
  /** The week on screen, carried to the other view. */
  week?: string;
  copy: ScheduleViewsCopy;
}) {
  // Without a crew schedule the crew and shifts views do not exist.
  const shown = SCHEDULE_VIEWS.filter(
    (view) => crewSchedule || (view !== "crew" && view !== "plan"),
  );
  return (
    <SectionTabs
      label={copy.label}
      current={current}
      tabs={shown.map((view) => ({
        id: view,
        href: scheduleViewHref(shopSlug, view, week),
        label: copy[view],
      }))}
    />
  );
}

/** The two views as both views' `loading.tsx` draws them. */
export function ScheduleViewsSkeleton() {
  return <SectionTabs pending count={SCHEDULE_VIEWS.length} />;
}
