import { render } from "@testing-library/react";
import { vi } from "vitest";
import { staffWeek, type WeekGap, type WeekPerson } from "@/features/crew-and-boats/staffing-week";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import type { AvailabilityBlock, CrewAssignmentRequest } from "@/lib/crew-and-boats/crew-requests";
import { StaffingWeek } from "./StaffingWeek";

/** The staffing week's shared fixtures: a Key Largo week and one render. */
export const TZ = "America/New_York";
export const MONDAY = "2026-08-24";
export const THURSDAY = "2026-08-27";

export const WORDS = {
  empty: "Nothing scheduled this week",
  askWontClose: "You add no seats to this session. Only another instructor does.",
};

export const KEIKO: WeekPerson = {
  personId: "person-1",
  name: "Keiko Tanaka",
  roles: ["Divemaster"],
  // Thursday 6:30 AM – 12:00 PM, Key Largo.
  shifts: [
    {
      id: "shift-1",
      startsAt: new Date("2026-08-27T10:30:00.000Z"),
      endsAt: new Date("2026-08-27T16:00:00.000Z"),
      note: "Dock",
    },
  ],
  crewingTrips: [],
};

export function renderWeek({
  people = [KEIKO],
  gaps = [],
  canManage = true,
  canDecide = true,
  blocks = [],
  requests = [],
  viewer,
  dayParam,
}: {
  people?: WeekPerson[];
  gaps?: WeekGap[];
  canManage?: boolean;
  canDecide?: boolean;
  blocks?: AvailabilityBlock[];
  requests?: CrewAssignmentRequest[];
  viewer?: { personId: string; isCrew: boolean; holdsInstructorRole: boolean };
  /** The day opened under the phone calendar; today when omitted. */
  dayParam?: string;
} = {}) {
  const week = staffWeek({
    people,
    gaps,
    weekStart: MONDAY,
    timeZone: TZ,
    today: THURSDAY,
    blocks,
    requests,
    viewer,
    // Before every meeting in these fixtures, so a departure is never "past".
    now: new Date("2026-08-20T00:00:00.000Z"),
  });
  return render(
    <StaffingWeek
      week={week}
      t={staffTranslator(DEFAULT_DIVER_LOCALE)}
      links={{
        rangeLabel: "Aug 24 – 30, 2026",
        dayHrefPrefix: "/shop/blue-mantis/staffing?week=2026-08-24&day=",
        previousHref: "/shop/blue-mantis/staffing?week=2026-08-17",
        nextHref: "/shop/blue-mantis/staffing?week=2026-08-31",
        thisWeekHref: null,
      }}
      // The source locale: these tests read the English bundle.
      locale={DEFAULT_DIVER_LOCALE}
      timeZone={TZ}
      shopSlug="blue-mantis"
      canManage={canManage}
      canDecide={canDecide}
      dayParam={dayParam}
      deleteShiftAction={vi.fn()}
      requestAction={vi.fn()}
      decideRequestAction={vi.fn()}
    />,
  );
}
