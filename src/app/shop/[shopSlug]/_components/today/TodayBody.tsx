import { after } from "next/server";
import { Suspense } from "react";
import { ArrivalLookup } from "@/app/shop/[shopSlug]/_components/today/ArrivalLookup";
import { FlySafeFollowUps } from "@/app/shop/[shopSlug]/_components/today/FlySafeFollowUps";
import { HomeScreenInstallSlot } from "@/app/shop/[shopSlug]/_components/today/HomeScreenInstallSlot";
import { ReleaseStillSample } from "@/app/shop/[shopSlug]/_components/today/ReleaseStillSample";
import { TodayCatchUpSlot } from "@/app/shop/[shopSlug]/_components/today/TodayCatchUp";
import { TodayFirstBookable } from "@/app/shop/[shopSlug]/_components/today/TodayFirstBookable";
import { TodayNoticeStack } from "@/app/shop/[shopSlug]/_components/today/TodayNoticeStack";
import { TodayOrientation } from "@/app/shop/[shopSlug]/_components/today/TodayOrientation";
import { YourWeek } from "@/app/shop/[shopSlug]/_components/today/YourWeek";
import type { ShopSurface } from "@/features/accounts/session";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import { trackEvent } from "@/lib/platform/analytics";
import { reportRenderQueries } from "@/lib/platform/observability/query-timing";
import { noticeFromParam } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { AUTH_NOTICES } from "../auth-notices";

import { TodayHeader } from "./TodayHeader";
import { TodayWork } from "./TodayWork";
import { EVENING_NOTICES } from "./today-notices";
import { readToday } from "./today-reading";

/** Every word a control on Today says for itself, for the one provider around them. */
const TODAY_WORDS = [
  "shopHome.arrivals.label",
  "shopHome.arrivals.placeholder",
  "shopHome.install",
  "closeout.recap",
  "today.helpRequest",
  "today.paymentAction",
  "today.resendConfirmation",
  "trips.roster.agencyCheckAll",
  "divers.certifications.agencyCheck",
  "divers.certifications.checkWithAgency",
  "divers.certifications.searchAgencyPortal",
  "divers.certifications.checkWithAgencyMemberSignIn",
  "divers.shared.agencies",
  "divers.notices.invalid",
  "divers.notices.cardUndoFailed",
  "shared.certificationSummary.nitrox",
  "shared.readiness.specialties",
  "shared.undoToast",
  "shared.waiverSend",
  "shared.sendHold.undo",
  "trips.partyWaiverQueue.counter",
  "shared.limits.sendLimit",
  "words.busy.undoing",
  "words.busy.adding",
  "words.busy.saving",
  "words.busy.restoring",
  "words.busy.sending",
  "words.did.copied",
] as const;

export async function TodayBody({
  session,
  db,
  shop,
  shopSlug,
  created,
  seriesCount,
  email,
  notice,
  noted,
  arrivalQuery,
}: {
  session: ShopSurface["session"];
  db: ShopSurface["db"];
  shop: ShopSurface["shop"];
  shopSlug: string;
  created: string | undefined;
  seriesCount: number;
  email: string | undefined;
  notice: string | undefined;
  /** A departure whose recap note was just saved; re-opens that station's editor. */
  noted: string | undefined;
  /** What the desk typed into the arrival lookup; `""` for none. */
  arrivalQuery: string;
}) {
  const locale = await requestLocale(shop.defaultLocale);
  reportRenderQueries("/shop/[shopSlug]", after);
  const t = staffTranslator(locale);
  // `Object.hasOwn`, not `AUTH_NOTICES[notice]`: `notice` is an attacker-supplied
  // query param, and a bare lookup resolves `?notice=constructor` off the
  // prototype (src/lib/platform/staff-notices.ts).
  const authNoticeKey = noticeFromParam(notice, AUTH_NOTICES);

  const now = nowDate();
  const reading = await readToday({
    session,
    db,
    shop,
    shopSlug,
    created,
    seriesCount,
    arrivalQuery,
    now,
    locale,
    t,
  });
  const { home, moments, orientationRole, hasWorkToShow } = reading;
  const { showFirstRunChecklist, firstBookableMoment, showOrientation, publicScheduleUrl } =
    moments;
  // Blocker frequency, after the response so it never delays the queue: how many
  // divers still can't board today, and how many jobs are urgent right now.
  const blockedToday = home.work.departures.reduce((sum, departure) => sum + departure.blocked, 0);
  const urgentJobs = home.work.actions.filter((action) => action.urgency === "now").length;
  after(() => trackEvent({ name: "blockers_surfaced", count: blockedToday, urgent: urgentJobs }));

  return (
    <>
      <TodayHeader {...{ reading, shop, shopSlug, now, locale, t }} />

      <TodayCatchUpSlot shopSlug={shopSlug} locale={locale} />

      {created && firstBookableMoment ? (
        <TodayFirstBookable
          shopSlug={shopSlug}
          created={created}
          seriesCount={seriesCount}
          publicScheduleUrl={publicScheduleUrl}
          t={t}
        />
      ) : null}

      <TodayNoticeStack
        created={created}
        seriesCount={seriesCount}
        firstBookableMoment={firstBookableMoment}
        email={email}
        authNoticeKey={authNoticeKey}
        eveningNotice={noticeFromParam(notice, EVENING_NOTICES)}
        t={t}
      />

      {showOrientation && orientationRole ? (
        <TodayOrientation
          shopSlug={shopSlug}
          orientationRole={orientationRole}
          nextDepartureTripId={home.work.nextDeparture?.tripId}
          hasWorkToShow={hasWorkToShow}
          t={t}
        />
      ) : null}

      <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={TODAY_WORDS}>
        {home.counterOpen ? (
          <ArrivalLookup
            query={arrivalQuery}
            rows={home.arrivalRows}
            elsewhere={home.arrivalElsewhereRows}
            shopSlug={shopSlug}
            locale={locale}
            timeZone={shop.timezone}
            t={t}
          />
        ) : null}

        <FlySafeFollowUps {...{ db, shop, shopSlug, now, t }} />
        <ReleaseStillSample
          db={db}
          shop={shop}
          roles={session.user.roles}
          firstRun={showFirstRunChecklist}
          t={t}
        />
        <TodayWork {...{ reading, session, db, shop, noted, shopSlug, now, locale, t }} />

        {shop.crewScheduleEnabled ? (
          <Suspense fallback={null}>
            <YourWeek
              listedTripIds={
                home.lens === "sessions" ? home.work.crewedSessions.map((row) => row.tripId) : []
              }
              db={db}
              shopId={shop.id}
              shopSlug={shopSlug}
              personId={session.user.personId}
              timeZone={shop.timezone}
              locale={locale}
              now={now}
              diversPerDivemaster={shop.diversPerDivemaster}
            />
          </Suspense>
        ) : null}
        <HomeScreenInstallSlot roles={session.user.roles} />
      </StaffIntlProvider>
    </>
  );
}
