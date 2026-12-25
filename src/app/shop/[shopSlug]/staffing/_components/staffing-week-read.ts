import type { requireShopSurface } from "@/features/accounts/session";
import { getStaffingPage } from "@/features/crew-and-boats/staffing";
import {
  filterStaffWeek,
  staffSchedulePerson,
  staffWeek,
} from "@/features/crew-and-boats/staffing-week";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { staffRoleLabels } from "@/i18n/staff-role-labels";
import { mayCrew } from "@/lib/accounts/authz";
import { inWaterCrewRole } from "@/lib/crew-and-boats/crew-roles";
import { resolveWeekStart } from "@/lib/crew-and-boats/week-board";
import { calendarDateInTimezone, shiftCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { parseWallTime, wallTimeToUtc } from "@/lib/time/zoned";

type ShopSurface = Awaited<ReturnType<typeof requireShopSurface>>;

/**
 * **The crew week, read once for both of its faces**: the Crew screen (`staffing/page.tsx`) and the
 * rota sheet printed from it (`staffing/print/page.tsx`).
 */
export async function readStaffingWeek({
  db,
  shop,
  session,
  week: weekParam,
  t,
  person,
}: Pick<ShopSurface, "db" | "session" | "shop"> & {
  /** The raw `?week=` value. */
  week: string | undefined;
  t: StaffTranslator;
  person: string | undefined;
}) {
  // Through the clock, not `new Date()`, and through the *shop's* zone, not the host's: this one
  // value decides which week the page opens on, which column is Today, and which days are already
  // behind.
  const now = nowDate();
  const today = calendarDateInTimezone(now, shop.timezone);
  // The same `?week=` grammar the schedule board pages by, over the same dates
  // (`src/lib/crew-and-boats/week-board.ts`; ADR 20260827-clearwater-surface-language, decision 5).
  const weekStart = resolveWeekStart(weekParam, today);
  const weekEnd = shiftCalendarDate(weekStart, 6);
  // The week's boundaries are **shop-local midnights**, turned into instants here.
  const fromWall = parseWallTime(weekStart, "00:00");
  const toWall = parseWallTime(shiftCalendarDate(weekStart, 7), "00:00");
  if (!fromWall || !toWall) return null;
  // The grid, the away blocks of the week and the requests hanging off its gaps
  // (`getStaffingPage`).
  const {
    view,
    blocks,
    canManageStaffAccounts: canManage,
    crewRequests,
    pendingTimeOff,
  } = await getStaffingPage(
    db,
    shop,
    {
      from: wallTimeToUtc(fromWall, shop.timezone),
      to: wallTimeToUtc(toWall, shop.timezone),
      firstDay: weekStart,
      lastDay: weekEnd,
      today,
    },
    session.user.personId,
  );

  const week = staffWeek({
    // A declined ask counts as nothing on the grid; it is only on its owner's Shifts tab.
    blocks: blocks.filter((block) => block.status !== "declined"),
    requests: crewRequests,
    // Who is reading. `isCrew` is deliberately every role that can crew: a captain asking to run Saturday's
    // boat is the ordinary case, and narrowing it to instructors would rebuild the "only the owner
    // writes here" shape this slice exists to open (ADR 20260902-crew-requests-and-blackouts).
    viewer: {
      personId: session.user.personId,
      isCrew: mayCrew(session.user.roles),
      holdsInstructorRole:
        inWaterCrewRole({ tripRole: null, shopRoles: session.user.roles }) === "instructor",
    },
    now,
    people: view.staff.map((member) => ({
      personId: member.person.id,
      name: member.person.fullName,
      photoUrl: member.person.staffPhotoPath,
      roles: staffRoleLabels(t, member.roles),
      shifts: member.shifts.map((shift) => ({
        id: shift.id,
        startsAt: shift.startsAt,
        endsAt: shift.endsAt,
        note: shift.note,
      })),
      crewingTrips: member.crewingTrips,
    })),
    gaps: view.gapTrips,
    weekStart,
    timeZone: shop.timezone,
    today,
  });

  const selectedPerson = staffSchedulePerson({
    requested: person,
    viewerId: session.user.personId,
    canManage,
    staffIds: view.staff.map((member) => member.person.id),
  });
  return {
    today,
    weekStart,
    weekEnd,
    view,
    blocks,
    pendingTimeOff,
    canManage,
    week: filterStaffWeek(week, selectedPerson),
    selectedPerson,
  };
}
