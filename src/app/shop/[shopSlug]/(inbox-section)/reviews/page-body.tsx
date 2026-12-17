import Link from "next/link";
import { EmptyState } from "@/components/EmptyState";
import { StaffNoticeBanner } from "@/components/StaffNoticeBanner";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { GroupLabel } from "@/components/ui/group-label";
import type { StaffReview } from "@/features/after-the-dive/reviews";
import {
  getReviewsPage,
  REVIEW_MODERATION_REASONS,
  staffReviewNarrow,
} from "@/features/after-the-dive/reviews-page";
import { STAFF_PULSE_CATEGORY_KEYS } from "@/i18n/next-dive-labels";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { ratingIsWithheld, reviewsToRepublishForRating } from "@/lib/after-the-dive/reviews";
import { noticeFromParam, shopPath } from "@/lib/platform/staff-notices";
import { publicReviewsPath } from "@/lib/public-site/public-routes";
import { nowDate } from "@/lib/time/clock";
import { formatShortDate } from "@/lib/time/format";
import { utcToWallTime, wallTimeToUtc } from "@/lib/time/zoned";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { StaffListPagination } from "../../_components/StaffListPagination";
import {
  type BulkPublishCopy,
  PublishAllButton,
  PublishAllProvider,
  PublishAllStatus,
} from "../../reviews/_components/ReviewBulkPublish";
import { type ReviewGroup, ReviewLedgerRow } from "../../reviews/_components/ReviewLedgerRow";
import { ReviewLinkEmptyForm } from "../../reviews/_components/ReviewLinkEmptyForm";
import { ReviewNarrowChips, reviewsPageHref } from "../../reviews/_components/ReviewNarrowChips";
import { ReviewRowProvider } from "../../reviews/_components/ReviewRowActions";
import { ReviewsAggregateLine } from "../../reviews/_components/ReviewsAggregateLine";
import {
  loadReviewAssists,
  ReviewThemes,
  reviewFlagWords,
} from "../../reviews/_components/review-assists";
import { PULSE_NOTICES, REVIEW_REASON_KEYS } from "../../reviews/_components/review-page-copy";
import { reviewReplyContext } from "../../reviews/_components/review-reply-context";
import { reviewRowCopy } from "../../reviews/_components/review-row-copy";
import { pulseReaderOrInbox } from "../../reviews/_lib/pulse-reader";
import { markPulseAddressedAction } from "../../reviews/actions";

/**
 * **Reviews is a worklist first** (ADR 20260827-people-not-lists, decision 3;
 * the language is 20260827-clearwater-surface-language).
 *
 * Three groups in the order the work runs: what is waiting on a read, then the
 * published record, then what the shop took down. The group header owns the
 * state word and the count for every row beneath it, so no row wears a status
 * pill; the four stat tiles that used to sit above the list collapsed into the
 * one aggregate line, under the Reviews tab it describes (fourth UX review,
 * item 30). The groups *are* the state filter; the chips narrow by what a
 * review says ("3 stars and under", "With a comment"), never by its state.
 *
 * **The suppression floor's arithmetic is untouched.** A hidden review still
 * counts against the share that decides whether DiveDay publishes this shop's
 * rating (ADR 20260813-review-moderation-has-a-floor); only where that fact
 * renders has moved. And "Hidden" stays the honest word: a review the shop
 * declined to publish is not deleted — a shop cannot delete words it did not
 * write — so the soft-delete vocabulary ban does not reach this page.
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
  // The current calendar month in the shop's own timezone — "this month" means
  // the same thing here as it does on the reports page (src/lib/time/zoned.ts).
  const nowWall = utcToWallTime(nowDate(), timezone);
  const monthStart = wallTimeToUtc(
    { year: nowWall.year, month: nowWall.month, day: 1, hour: 0, minute: 0 },
    timezone,
  );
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
      monthStart,
      canReadPulses,
    }),
    reviewReplyContext(db, shop, session.user.personId, t),
  ]);
  const canManageSettings = can.manageSettings;
  // Whether DiveDay has stopped publishing this shop's rating as a machine-readable claim.
  const ratingWithheld = ratingIsWithheld(aggregate);
  // `noticeFromParam`, never a bare lookup: the param is attacker-supplied.
  const pulseNotice = noticeFromParam(notice, PULSE_NOTICES);
  const base = shopPath(shopSlug, "reviews");
  const rowCopy = reviewRowCopy(t);
  /** The reason list, worded once for every row's picker. */
  const hideReasons = REVIEW_MODERATION_REASONS.map((reason) => ({
    value: reason,
    label: t(REVIEW_REASON_KEYS[reason]),
  }));
  /**
   * `t.raw`, not `t`: these carry a `{count}` whose value is only known on the client, after the
   * action answers.
   */
  const bulkCopy: BulkPublishCopy = {
    publishedManyOne: t.raw("reviews.notice.publishedManyOne"),
    publishedManyOther: t.raw("reviews.notice.publishedManyOther"),
    error: t("reviews.notice.error"),
  };
  const pageHref = (target: number) => reviewsPageHref(base, narrow, target);

  const published = moderatedPage.reviews.filter((review) => review.isPublished);
  const hidden = moderatedPage.reviews.filter((review) => review.isHidden);
  // Publish-all releases reviews; a published one waiting only on its crew
  // thanks has nothing to publish.
  const waitingIds = waitingPage.reviews
    .filter((review) => !review.isPublished)
    .map((review) => review.id);
  // Nothing to read and nothing to do: the page's own empty state speaks
  // instead of three headings over three absences. Narrowed, the chips stay.
  const nothingAtAll = waitingPage.total === 0 && moderatedPage.total === 0;

  const assists = await loadReviewAssists(db, shop, waitingPage.reviews, canManageSettings);
  const rows = (reviews: StaffReview[], group: ReviewGroup) =>
    reviews.map((review) => (
      <ReviewLedgerRow
        key={review.id}
        review={review}
        group={group}
        shopSlug={shopSlug}
        locale={locale}
        timezone={timezone}
        t={t}
        reasonKeys={REVIEW_REASON_KEYS}
        reasons={hideReasons}
        copy={rowCopy}
        reply={reply}
        flags={group === "waiting" ? reviewFlagWords(assists, review.id, t) : []}
      />
    ));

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
        {canReadPulses && openPulses.length > 0 ? (
          <SectionCard title={t("reviews.pulseTitle")}>
            <ul className="divide-y divide-border">
              {openPulses.map((pulse) => (
                <li
                  key={pulse.id}
                  className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0 sm:items-center"
                >
                  <div className="min-w-56 flex-1">
                    <p className="text-base font-semibold">
                      {pulse.categories
                        .map((category) => t(STAFF_PULSE_CATEGORY_KEYS[category]))
                        .join(" · ")}
                    </p>
                    {pulse.note ? (
                      <p className="mt-1 break-words text-base text-pretty">{pulse.note}</p>
                    ) : null}
                    <p className="mt-1 text-xs text-muted">
                      {t.rich("reviews.pulseMeta", {
                        diverName: pulse.diverName,
                        tripTitle: pulse.tripTitle,
                        date: formatShortDate(pulse.tripStartsAt, locale, timezone),
                        diver: (chunks) => (
                          <Link
                            href={shopPath(shopSlug, "divers", pulse.personId)}
                            className="font-medium text-primary hover:underline"
                          >
                            {chunks}
                          </Link>
                        ),
                        trip: (chunks) => (
                          <Link
                            href={shopPath(shopSlug, "trips", pulse.tripId)}
                            className="font-medium text-primary hover:underline"
                          >
                            {chunks}
                          </Link>
                        ),
                      })}
                    </p>
                  </div>
                  <form action={markPulseAddressedAction} className="max-sm:ms-auto">
                    <input type="hidden" name="pulseId" value={pulse.id} />
                    <SubmitButton
                      pendingLabel={t("words.busy.saving")}
                      ariaLabel={`${t("reviews.pulseMarkAddressed")} — ${pulse.diverName}`}
                      className={buttonClass({ variant: "secondary", size: "sm" })}
                    >
                      {t("reviews.pulseMarkAddressed")}
                    </SubmitButton>
                  </form>
                </li>
              ))}
            </ul>
          </SectionCard>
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
          <PublishAllProvider>
            <PublishAllStatus copy={bulkCopy} className="mb-4" />

            <ReviewRowProvider copy={rowCopy}>
              <div className="space-y-10">
                <ReviewThemes themes={assists.themes} t={t} />
                {waitingPage.reviews.length > 0 ? (
                  <section aria-labelledby="reviews-waiting">
                    <div className="flex items-baseline justify-between gap-3">
                      <GroupLabel as="h2" id="reviews-waiting">
                        {t("reviews.group.waiting", { count: waitingPage.total })}
                      </GroupLabel>
                      {waitingIds.length > 1 ? (
                        <PublishAllButton
                          reviewIds={waitingIds}
                          label={t("reviews.publishAll", { count: waitingIds.length })}
                          pendingLabel={t("words.busy.saving")}
                          className={buttonClass({ variant: "link", size: "sm", flush: true })}
                        />
                      ) : null}
                    </div>
                    <ul className="mt-2">{rows(waitingPage.reviews, "waiting")}</ul>
                  </section>
                ) : null}

                {published.length > 0 ? (
                  <section aria-labelledby="reviews-published">
                    <GroupLabel as="h2" id="reviews-published">
                      {t("reviews.group.published", { count: groups.published })}
                    </GroupLabel>
                    <ul className="mt-2">{rows(published, "published")}</ul>
                  </section>
                ) : null}

                {hidden.length > 0 ? (
                  <section aria-labelledby="reviews-hidden">
                    <GroupLabel as="h2" id="reviews-hidden">
                      {t("reviews.group.hidden", { count: groups.hidden })}
                    </GroupLabel>
                    <ul className="mt-2">{rows(hidden, "hidden")}</ul>
                  </section>
                ) : null}
              </div>
            </ReviewRowProvider>
          </PublishAllProvider>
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
