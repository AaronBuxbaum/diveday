import Link from "next/link";
import { redirect } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { EmptyState } from "@/components/EmptyState";
import { FlashParams } from "@/components/FlashParams";
import { buttonClass } from "@/components/ui/button";
import { ShopNotice } from "@/components/ui/outcome";
import { noticeRole } from "@/components/ui/tone";
import { WeekPager } from "@/components/ui/week-pager";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { type StaffMessageKey, staffTranslator } from "@/i18n/staff-messages";
import { shiftWeek, WEEK_PARAM, weekStartOf } from "@/lib/crew-and-boats/week-board";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { formatCalendarDateRange } from "@/lib/time/format";
import type { StaffPageBodyProps } from "../_components/declare-staff-page";
import { ScheduleViews, scheduleViewsCopy } from "../schedule/_components/ScheduleViews";
import { CrewPageHeader } from "./_components/CrewPageHeader";
import { SchedulePicker } from "./_components/SchedulePicker";
import { StaffingMyWeek } from "./_components/StaffingMyWeek";
import { StaffingWarnings } from "./_components/StaffingWarnings";
import { StaffingWeek } from "./_components/StaffingWeek";
import { weekDayFaces } from "./_components/staffing-day-faces";
import { readStaffingWeek } from "./_components/staffing-week-read";
import { TimeOffApprovals } from "./_components/TimeOffApprovals";
import {
  createShiftAction,
  decideAwayAction,
  decideCrewRequestAction,
  deleteAwayAction,
  deleteShiftAction,
  requestCrewAction,
  saveAwayAction,
} from "./actions";

/**
 * A notice query param maps to a message key, never to a sentence — the words come from the staff
 * bundle at render time (docs ADR 20260730-staff-copy-localization).
 */
const notices: Record<string, { tone: "success" | "danger" | "warning"; key: StaffMessageKey }> = {
  "shift-saved": { tone: "success", key: "staffing.notice.shiftSaved" },
  "shift-deleted": { tone: "success", key: "staffing.notice.shiftDeleted" },
  overlap: { tone: "danger", key: "staffing.notice.overlap" },
  "staff-not-found": { tone: "danger", key: "staffing.notice.staffNotFound" },
  invalid: { tone: "danger", key: "staffing.notice.invalid" },
  "not-authorized": { tone: "danger", key: "staffing.notice.notAuthorized" },

  // The crew's own acts and the owner's answer.
  "away-saved": { tone: "success", key: "staffing.notice.awaySaved" },
  "away-deleted": { tone: "success", key: "staffing.notice.awayDeleted" },
  "away-requested": { tone: "success", key: "staffing.notice.awayRequested" },
  "away-approved": { tone: "success", key: "staffing.notice.awayApproved" },
  "away-declined": { tone: "success", key: "staffing.notice.awayDeclined" },
  "request-sent": { tone: "success", key: "staffing.notice.requestSent" },
  "request-approved": { tone: "success", key: "staffing.notice.requestApproved" },
  // Loud on purpose: a shop that believes it has crewed a departure it has not
  // is the failure worth interrupting for.
  "request-approved-not-assigned": {
    tone: "warning",
    key: "staffing.notice.requestApprovedNotAssigned",
  },
  "request-swapped": { tone: "success", key: "staffing.notice.requestSwapped" },
  // Approved, assigned, and the session is *still* over an intro ratio.
  "request-approved-ratio-open": {
    tone: "warning",
    key: "staffing.notice.requestApprovedRatioOpen",
  },
  "request-declined": { tone: "success", key: "staffing.notice.requestDeclined" },
  "not-allowed": { tone: "danger", key: "staffing.notice.notAllowed" },
  "person-not-found": { tone: "danger", key: "staffing.notice.personNotFound" },
  "trip-not-found": { tone: "danger", key: "staffing.notice.tripNotFound" },
  "request-not-found": { tone: "danger", key: "staffing.notice.requestNotFound" },
  "invalid-range": { tone: "danger", key: "staffing.notice.invalidRange" },
};

const DAY_ADD_WORDS = [
  "staffing.mine",
  "staffing.addShift",
  "staffing.away.from",
  "staffing.away.to",
  "staffing.away.save",
  "staffing.optionalHint",
  "words.busy.saving",
] as const;

export async function StaffingPageBody({
  surface: { session, db, shop },
  params: { shopSlug },
  searchParams: query,
}: StaffPageBodyProps<
  { shopSlug: string },
  {
    week?: string;
    day?: string;
    notice?: string;
    person?: string;
    view?: string;
  }
>) {
  // A shop that keeps no crew schedule has no Crew view: a bookmark lands on
  // the week of departures it was one tab away from.
  if (!shop.crewScheduleEnabled) redirect(shopPath(shopSlug, "schedule", "board"));
  // Negotiated from the request, falling back to the shop's default — a staff
  // member reads dates and copy in their own language, not the shop row's.
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const read = await readStaffingWeek({
    db,
    shop,
    session,
    week: query[WEEK_PARAM],
    person: query.person,
    t,
  });
  if (!read) redirect(shopPath(shopSlug, "staffing"));
  const plan = query.view === "plan";
  const {
    today,
    weekStart,
    weekEnd,
    view,
    blocks,
    pendingTimeOff,
    canManage,
    week,
    selectedPerson,
  } = read;
  const notice = noticeFromParam(query.notice, notices);
  const pageNotice = notice;

  const myBlocks = blocks.filter((block) => block.personId === session.user.personId);
  const myShifts =
    view.staff.find((member) => member.person.id === session.user.personId)?.shifts ?? [];
  const selectedValue = selectedPerson === session.user.personId ? "me" : (selectedPerson ?? "all");
  const selectionQuery = `&person=${encodeURIComponent(selectedValue)}`;
  const staffingPath = shopPath(shopSlug, "staffing");
  // **Every act carries the week it was performed in**, so building next week's roster does not
  // throw the staffer back to this week after every save.
  const createShift = createShiftAction.bind(null, weekStart);
  const deleteShift = deleteShiftAction.bind(null, weekStart);
  // Crew requests and availability, plus the manager's answer.
  const requestCrew = requestCrewAction.bind(null, weekStart);
  const decideRequest = decideCrewRequestAction.bind(null, weekStart);
  const saveAway = saveAwayAction.bind(null, weekStart);
  const deleteAway = deleteAwayAction.bind(null, weekStart);
  const decideAway = decideAwayAction.bind(null, weekStart);
  return (
    <StaffPage width="full">
      {/* `week` is a reading of the page and stays in the URL; the rest is
          one-shot chrome. */}
      <FlashParams params={["notice"]} />
      <CrewPageHeader
        printHref={`${shopPath(shopSlug, "staffing", "print")}?${WEEK_PARAM}=${weekStart}${selectionQuery}`}
        t={t}
      />
      <ScheduleViews
        shopSlug={shopSlug}
        crewSchedule
        current={plan ? "plan" : "crew"}
        week={weekStart}
        copy={scheduleViewsCopy(t)}
      />

      {pageNotice ? (
        <div className="mb-6">
          <ShopNotice tone={pageNotice.tone} role={noticeRole(pageNotice.tone)}>
            {t(pageNotice.key)}
          </ShopNotice>
        </div>
      ) : null}

      {view.staff.length === 0 ? (
        <EmptyState
          titleAs="h2"
          title={t("staffing.working.rosterEmptyHeading")}
          body={
            canManage
              ? t("staffing.working.rosterEmptyManagerBody")
              : t("staffing.working.rosterEmptyBody")
          }
          action={
            canManage ? (
              <Link href={shopPath(shopSlug, "settings", "team")} className={buttonClass()}>
                {t("staffing.working.rosterEmptyAction")}
              </Link>
            ) : null
          }
        />
      ) : plan ? (
        <>
          <WeekPager
            className="mb-6"
            rangeLabel={formatCalendarDateRange(weekStart, weekEnd, locale)}
            previousHref={`${staffingPath}?view=plan&${WEEK_PARAM}=${shiftWeek(weekStart, -1)}`}
            nextHref={`${staffingPath}?view=plan&${WEEK_PARAM}=${shiftWeek(weekStart, 1)}`}
            thisWeekHref={weekStart === weekStartOf(today) ? null : `${staffingPath}?view=plan`}
            words={{
              previous: t("staffing.week.previous"),
              next: t("staffing.week.next"),
              thisWeek: t("staffing.week.thisWeek"),
            }}
          />
          <TimeOffApprovals
            pending={pendingTimeOff}
            locale={locale}
            t={t}
            decideAction={decideAway}
          />
          <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={DAY_ADD_WORDS}>
            <StaffingMyWeek
              days={weekDayFaces(week.days, locale)}
              shifts={myShifts}
              blocks={myBlocks}
              locale={locale}
              timeZone={shop.timezone}
              selfId={session.user.personId}
              people={
                canManage
                  ? view.staff.map((member) => ({
                      id: member.person.id,
                      name: member.person.fullName,
                    }))
                  : undefined
              }
              approvalRequired={shop.timeOffApprovalEnabled && !canManage}
              createShiftAction={createShift}
              saveAwayAction={saveAway}
              deleteShiftAction={deleteShift}
              deleteAwayAction={deleteAway}
              t={t}
            />
          </StaffIntlProvider>
          <StaffingWarnings shop={shop} shopSlug={shopSlug} view={view} locale={locale} />
        </>
      ) : (
        <>
          {!selectedPerson ? (
            <StaffingWarnings shop={shop} shopSlug={shopSlug} view={view} locale={locale} />
          ) : null}
          <StaffingWeek
            week={week}
            locale={locale}
            timeZone={shop.timezone}
            shopSlug={shopSlug}
            canManage={canManage}
            canDecide={canManage}
            deleteShiftAction={deleteShift}
            requestAction={requestCrew}
            decideRequestAction={decideRequest}
            dayParam={query.day}
            picker={
              <SchedulePicker
                week={weekStart}
                value={selectedValue}
                label={t("staffing.filter.person")}
                options={[
                  { value: "all", label: t("staffing.filter.all") },
                  { value: "me", label: t("staffing.filter.me") },
                  ...(canManage
                    ? view.staff
                        .filter((member) => member.person.id !== session.user.personId)
                        .map((member) => ({
                          value: member.person.id,
                          label: member.person.fullName,
                        }))
                    : []),
                ]}
              />
            }
            links={{
              rangeLabel: formatCalendarDateRange(weekStart, weekEnd, locale),
              dayHrefPrefix: `${staffingPath}?${WEEK_PARAM}=${weekStart}${selectionQuery}&day=`,
              previousHref: `${staffingPath}?${WEEK_PARAM}=${shiftWeek(weekStart, -1)}${selectionQuery}`,
              nextHref: `${staffingPath}?${WEEK_PARAM}=${shiftWeek(weekStart, 1)}${selectionQuery}`,
              thisWeekHref:
                weekStart === weekStartOf(today)
                  ? null
                  : `${staffingPath}?person=${encodeURIComponent(selectedValue)}`,
            }}
            t={t}
          />
        </>
      )}
    </StaffPage>
  );
}
