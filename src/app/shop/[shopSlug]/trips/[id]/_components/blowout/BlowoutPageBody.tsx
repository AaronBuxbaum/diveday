import { notFound } from "next/navigation";
import { EmptyState } from "@/components/EmptyState";
import { FlashParams } from "@/components/FlashParams";
import { ShopPageHeader, ShopStat } from "@/components/ShopPageHeader";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { getBlowoutPage } from "@/db/trips/blowouts";
import { requireShopSurface } from "@/features/accounts/session";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { type StaffMessageKey, type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { formatDateTimeTz, formatShortDate, formatTimeRangeTz } from "@/lib/time/format";
import {
  callBlowoutAction,
  releaseBlowoutRefundsAction,
  resumeBlowoutAction,
} from "../../blowout-actions";
import { BlowoutConfirmation } from "./BlowoutConfirmation";
import { ClassroomRecovery } from "./ClassroomRecovery";
import { HeldRefundsCard } from "./HeldRefundsCard";
import { nonBoatPickerOptions } from "./non-boat-picker-copy";
import { RecoveryGroups } from "./RecoveryGroups";
import { blowoutTitleKey } from "./title";

const ALTERNATIVE_WORDS = ["blowout.alternatives"] as const;

export const BLOWOUT_NOTICES: Record<string, { tone: "success" | "danger"; key: StaffMessageKey }> =
  {
    called: { tone: "success", key: "blowout.notices.called" },
    resumed: { tone: "success", key: "blowout.notices.resumed" },
    departed: { tone: "danger", key: "blowout.notices.departed" },
    "alternatives-invalid": { tone: "danger", key: "blowout.alternatives.invalid" },
    "recovery-saved": { tone: "success", key: "blowout.recovery.saved" },
    "recovery-busy": { tone: "danger", key: "blowout.recovery.busy" },
    "recovery-stale": { tone: "danger", key: "blowout.recovery.stale" },
    "recovery-invalid": { tone: "danger", key: "blowout.recovery.invalid" },
    error: { tone: "danger", key: "blowout.notices.error" },
    "refunds-released": { tone: "success", key: "blowout.notices.refundsReleased" },
    "refund-not-authorized": { tone: "danger", key: "blowout.notices.refundNotAuthorized" },
  };

/** The blow-out, a state of its departure (`?blowout=1`), in one of two modes. */
export async function BlowoutPageBody({
  shopSlug,
  tripId,
  notice,
}: {
  shopSlug: string;
  tripId: string;
  notice: string | undefined;
}) {
  const { db, shop, session } = await requireShopSurface(shopSlug);
  const [locale, page] = await Promise.all([
    requestLocale(shop.defaultLocale),
    getBlowoutPage(db, { shopId: shop.id, tripId, personId: session.user.personId }),
  ]);
  if (!page) notFound();
  const {
    trip,
    blowout,
    roster,
    nonBoatOffers,
    can: { callDay: canCallDay, refund: mayRefund },
  } = page;
  const t = staffTranslator(locale);
  const banner = noticeFromParam(notice, BLOWOUT_NOTICES);

  const header = (
    <BlowoutHeader {...{ trip, blowout, shopSlug, locale, t }} timezone={shop.timezone} />
  );

  if (!blowout) {
    const departed = trip.startsAt <= nowDate();
    return (
      <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={ALTERNATIVE_WORDS}>
        <BlowoutConfirmation
          header={header}
          notice={
            banner ? (
              <StaffNoticeBanner tone={banner.tone}>{t(banner.key)}</StaffNoticeBanner>
            ) : null
          }
          trip={trip}
          departed={departed}
          mayRefund={mayRefund}
          dayHref={
            !departed && canCallDay
              ? shopPath(
                  shopSlug,
                  "schedule",
                  "blowout",
                  "day",
                  calendarDateInTimezone(trip.startsAt, shop.timezone),
                )
              : null
          }
          roster={roster}
          alternativeOptions={nonBoatPickerOptions(nonBoatOffers, locale, shop.timezone, t)}
          call={callBlowoutAction.bind(null, tripId)}
          t={t}
        />
      </StaffIntlProvider>
    );
  }

  const divers = blowout.divers;
  // `sending` is normally transient, but a crashed pass can strand it — the
  // retry control reclaims those rows too (see resumeTripBlowout).
  const retryable = divers.some(
    (diver) =>
      diver.messageStatus === "failed" ||
      diver.messageStatus === "pending" ||
      diver.messageStatus === "sending",
  );

  return (
    <div>
      <FlashParams params={["notice"]} />
      {header}
      <div className="mt-6">
        {banner ? <StaffNoticeBanner tone={banner.tone}>{t(banner.key)}</StaffNoticeBanner> : null}
      </div>
      <HeldRefundsCard
        count={divers.filter((diver) => isCapturedPaymentStatus(diver.paymentStatus)).length}
        mayRefund={mayRefund}
        releaseAction={releaseBlowoutRefundsAction.bind(null, tripId)}
        t={t}
      />
      <RecoveryCounts divers={divers} t={t} />

      <ClassroomRecovery
        page={page}
        shopSlug={shopSlug}
        tripId={tripId}
        locale={locale}
        timezone={shop.timezone}
        dateRequestsEnabled={shop.dateRequestsEnabled}
        contactEmail={shop.contactEmail}
        contactPhone={shop.contactPhone}
        t={t}
      />
      {divers.length === 0 ? (
        <EmptyState title={t("blowout.record.empty")} className="mt-6" />
      ) : (
        <RecoveryGroups
          divers={divers}
          shopSlug={shopSlug}
          tripId={tripId}
          locale={locale}
          timezone={shop.timezone}
          t={t}
        />
      )}

      {retryable ? (
        <form action={resumeBlowoutAction.bind(null, tripId)} className="mt-6">
          <SubmitButton
            pendingLabel={t("blowout.record.resending")}
            className={buttonClass({ variant: "secondary" })}
          >
            {t("blowout.record.resend")}
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}

type BlowoutPage = NonNullable<Awaited<ReturnType<typeof getBlowoutPage>>>;

function BlowoutHeader({
  trip,
  blowout,
  shopSlug,
  locale,
  timezone,
  t,
}: Pick<BlowoutPage, "trip" | "blowout"> & {
  shopSlug: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  return (
    <ShopPageHeader
      // The way up is the departure this is about, in the word its own tab uses — the page used to
      // spend its eyebrow on a second copy of its own name ("Weather blow-out", above an `<h1>`
      // already reading "Call a blow-out?") and put the only link back to the trip in the actions
      // slot as a secondary button, where it competed with the one act on the page (principle 10).
      eyebrow={t("trips.surfaces.trip")}
      returnTo={shopPath(shopSlug, "trips", trip.id)}
      title={t(blowoutTitleKey(blowout))}
      meta={
        <div className="flex flex-col gap-1 text-sm text-muted">
          <span className="font-medium text-foreground">{trip.title}</span>
          <span>
            {formatShortDate(trip.startsAt, locale, timezone)} ·{" "}
            {formatTimeRangeTz(trip.startsAt, trip.endsAt, locale, timezone)}
          </span>
          {blowout ? (
            <span>
              {t("blowout.record.calledBy", {
                name: blowout.calledByName ?? "—",
                when: formatDateTimeTz(blowout.calledAt, locale, timezone),
              })}
            </span>
          ) : null}
        </div>
      }
    />
  );
}

function RecoveryCounts({
  divers,
  t,
}: {
  divers: NonNullable<BlowoutPage["blowout"]>["divers"];
  t: StaffTranslator;
}) {
  const sent = divers.filter((diver) => diver.messageStatus === "sent").length;
  const rebooked = divers.filter((diver) => diver.rebooked).length;
  const unresolved = divers.filter(
    (diver) => !diver.rebooked && diver.recoveryEvents.at(-1)?.outcome !== "declined",
  ).length;
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <ShopStat
        label={t("blowout.record.notified")}
        value={`${sent}/${divers.length}`}
        tone={sent === divers.length ? "success" : "warning"}
      />
      <ShopStat
        label={t("blowout.record.rebooked")}
        value={rebooked}
        detail={t("blowout.record.rebookedDetail")}
        tone={rebooked > 0 ? "success" : "default"}
      />
      <a
        href={
          unresolved > 0
            ? "#unresolved-recovery"
            : rebooked > 0
              ? "#rebooked-recovery"
              : "#declined-recovery"
        }
        className="grid row-span-2 grid-rows-subgrid rounded-lg"
      >
        <ShopStat
          label={t("blowout.record.unresolved")}
          value={unresolved}
          detail={
            unresolved === 0
              ? t("blowout.record.allResolvedDetail")
              : t("blowout.record.unresolvedDetail")
          }
          tone={unresolved === 0 ? "success" : "warning"}
        />{" "}
      </a>
    </div>
  );
}
