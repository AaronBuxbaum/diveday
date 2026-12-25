import Link from "next/link";
import { EmptyState } from "@/components/EmptyState";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { buttonClass } from "@/components/ui/button";
import { getReviewsPage, staffReviewNarrow } from "@/features/after-the-dive/reviews-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { ratingIsWithheld, reviewsToRepublishForRating } from "@/lib/after-the-dive/reviews";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { publicReviewsPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { StaffListPagination } from "../../_components/StaffListPagination";
import { OpenPulses } from "../../reviews/_components/OpenPulses";
import { ReviewLinkEmptyForm } from "../../reviews/_components/ReviewLinkEmptyForm";
import { ReviewNarrowChips, reviewsPageHref } from "../../reviews/_components/ReviewNarrowChips";
import { ReviewsAggregateLine } from "../../reviews/_components/ReviewsAggregateLine";
import { ReviewWorklist } from "../../reviews/_components/ReviewWorklist";
import { loadReviewAssists } from "../../reviews/_components/review-assists";
import { PULSE_NOTICES } from "../../reviews/_components/review-page-copy";
import { reviewReplyContext } from "../../reviews/_components/review-reply-context";
import { pulseReaderOrInbox } from "../../reviews/_lib/pulse-reader";

/** "This month" means the same thing here as it does on the reports page (src/lib/time/zoned.ts). */
function startOfThisMonth(timezone: string): Date {
  const { year, month } = utcToWallTime(nowDate(), timezone);
  return wallTimeToUtc({ year, month, day: 1, hour: 0, minute: 0 }, timezone);
}

/**
 * **Reviews is a worklist first** (ADR 20260827-people-not-lists, decision 3; the language is
 * 20260827-clearwater-surface-language). A hidden review still counts against the share that
 * decides whether DiveDay publishes this shop's rating (ADR
 * 20260813-review-moderation-has-a-floor).
 */
export async function ReviewsPageBody({
  surface: { session, db, shop },
  params: { shopSlug },
  searchParams: { page, notice, show },
}: StaffPageBodyProps<{ shopSlug: string }, { page?: string; notice?: string; show?: string }>) {
  const narrow = staffReviewNarrow(show);
  // Who may read the private pulses, and the way out while reviews are off.
  const canReadPulses = await pulseReaderOrInbox(db, shop, session.user.personId);
  const locale = await requestLocale(shop.defaultLocale);
  const timezone = shop.timezone ?? "UTC";
  // **The worklist is read whole, not paged.** It is the reason to open this page, and a queue
  // split across pages is a queue you cannot see the end of.
  const t = staffTranslator(locale);
  const [
    { can, waitingPage, moderatedPage, aggregate, monthAggregate, groups, openPulses },
    reply,
  ] = await Promise.all([
    getReviewsPage(db, session.user.shopId, session.user.personId, {
      narrow,
      page: Number.parseInt(page ?? "", 10),
      monthStart: startOfThisMonth(timezone),
      canReadPulses,
    }),
    reviewReplyContext(db, shop, session.user.personId),
  ]);
  const canManageSettings = can.manageSettings;
  // Whether DiveDay has stopped publishing this shop's rating as a machine-readable claim.
  const ratingWithheld = ratingIsWithheld(aggregate);
  // `noticeFromParam`, never a bare lookup: the param is attacker-supplied.
  const pulseNotice = noticeFromParam(notice, PULSE_NOTICES);
  const base = shopPath(shopSlug, "reviews");
  const pageHref = (target: number) => reviewsPageHref(base, narrow, target);

  // Nothing to read and nothing to do: the page's own empty state speaks
  // instead of three headings over three absences. Narrowed, the chips stay.
  const nothingAtAll = waitingPage.total === 0 && moderatedPage.total === 0;

  const assists = await loadReviewAssists(db, shop, waitingPage.reviews, canManageSettings);
  return (
    <>
      <div className="mb-6 flex justify-end">
        <Link
          href={publicReviewsPath(shopSlug)}
          target="_blank"
          rel="noreferrer"
          className={buttonClass({ variant: "secondary" })}
        >
          {t("reviews.viewPublicPage")}
        </Link>
      </div>
      <ReviewsAggregateLine aggregate={aggregate} month={monthAggregate} t={t} className="mb-4" />
      {narrow || !nothingAtAll ? <ReviewNarrowChips base={base} narrow={narrow} t={t} /> : null}

      {ratingWithheld ? (
        <StaffNoticeBanner tone="warning">
          {t("reviews.ratingWithheld", { count: reviewsToRepublishForRating(aggregate) })}
        </StaffNoticeBanner>
      ) : null}

      {pulseNotice ? (
        <StaffNoticeBanner tone={pulseNotice.tone}>{t(pulseNotice.key)}</StaffNoticeBanner>
      ) : null}

      <div className="space-y-10">
        {canReadPulses ? (
          <OpenPulses
            pulses={openPulses}
            shopSlug={shopSlug}
            locale={locale}
            timezone={timezone}
            t={t}
          />
        ) : null}

        {nothingAtAll && narrow ? (
          <p className="text-sm text-muted">{t("reviews.narrow.none")}</p>
        ) : nothingAtAll ? (
          <EmptyState
            title={t("reviews.emptyHeading")}
            body={t("reviews.emptyDetail")}
            /* The one field the shop can set here. */
            action={
              canManageSettings ? <ReviewLinkEmptyForm reviewUrl={shop.reviewUrl} t={t} /> : null
            }
          />
        ) : (
          <ReviewWorklist
            waiting={waitingPage}
            moderated={moderatedPage.reviews}
            groups={groups}
            assists={assists}
            reply={reply}
            shopSlug={shopSlug}
            locale={locale}
            timezone={timezone}
            t={t}
          />
        )}
      </div>

      <StaffListPagination
        t={t}
        pagination={moderatedPage}
        href={pageHref}
        totalLabel={t("reviews.pagination.total", { count: moderatedPage.total })}
      />
    </>
  );
}
