import { buttonClass } from "@/components/ui/button";
import type { StaffReview } from "@/features/after-the-dive/reviews";
import { REVIEW_MODERATION_REASONS } from "@/features/after-the-dive/reviews-page";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { PublishAllButton, PublishAllProvider, PublishAllStatus } from "./ReviewBulkPublish";
import { ReviewGroupSection } from "./ReviewGroupSection";
import { type ReviewGroup, ReviewLedgerRow } from "./ReviewLedgerRow";
import { ReviewRowProvider } from "./ReviewRowActions";
import { type ReviewAssists, ReviewThemes, reviewFlagWords } from "./review-assists";
import { REVIEW_REASON_KEYS } from "./review-page-copy";
import type { ReviewReplyContext } from "./review-reply-context";

const REVIEW_WORDS = [
  "reviews.notice",
  "reviews.reply",
  "reviews.publish",
  "reviews.republish",
  "reviews.hide",
  "reviews.hideConfirm",
  "reviews.hideReasonLabel",
  "reviews.hideReasonPlaceholder",
  "reviews.hideNoteLabel",
  "reviews.holdThanks",
  "reviews.passThanks",
  "reviews.markStandout",
  "reviews.removeStandout",
  "shared.undoToast",
  "words.busy.saving",
  "words.busy.undoing",
] as const;

/** The reviews in their three groups: waiting to be read, published, and hidden. */
export function ReviewWorklist({
  waiting,
  moderated,
  groups,
  assists,
  reply,
  shopSlug,
  locale,
  timezone,
  t,
}: {
  waiting: { reviews: readonly StaffReview[]; total: number };
  moderated: readonly StaffReview[];
  /** How many each group holds in all, past the page of them shown. */
  groups: { published: number; hidden: number };
  assists: ReviewAssists;
  reply: ReviewReplyContext;
  shopSlug: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  /** The reason list, worded once for every row's picker. */
  const hideReasons = REVIEW_MODERATION_REASONS.map((reason) => ({
    value: reason,
    label: t(REVIEW_REASON_KEYS[reason]),
  }));
  const published = moderated.filter((review) => review.isPublished);
  const hidden = moderated.filter((review) => review.isHidden);
  // Publish-all releases reviews; a published one waiting only on its crew
  // thanks has nothing to publish.
  const waitingIds = waiting.reviews
    .filter((review) => !review.isPublished)
    .map((review) => review.id);
  const rowProps = (review: StaffReview, group: ReviewGroup) => ({
    review,
    group,
    shopSlug,
    locale,
    timezone,
    t,
    reasonKeys: REVIEW_REASON_KEYS,
    reasons: hideReasons,
    reply,
    flags: group === "waiting" ? reviewFlagWords(assists, review.id, t) : [],
  });

  return (
    <StaffIntlProvider locale={locale} timeZone={timezone} namespaces={REVIEW_WORDS}>
      <PublishAllProvider>
        <PublishAllStatus className="mb-4" />

        <ReviewRowProvider>
          <div className="space-y-10">
            <ReviewThemes themes={assists.themes} t={t} />
            <ReviewGroupSection
              id="reviews-waiting"
              label={t("reviews.group.waiting", { count: waiting.total })}
              act={
                waitingIds.length > 1 ? (
                  <PublishAllButton
                    reviewIds={waitingIds}
                    label={t("reviews.publishAll", { count: waitingIds.length })}
                    pendingLabel={t("words.busy.saving")}
                    className={buttonClass({ variant: "link", size: "sm", flush: true })}
                  />
                ) : null
              }
            >
              {waiting.reviews.map((review) => (
                <ReviewLedgerRow key={review.id} {...rowProps(review, "waiting")} />
              ))}
            </ReviewGroupSection>
            <ReviewGroupSection
              id="reviews-published"
              label={t("reviews.group.published", { count: groups.published })}
            >
              {published.map((review) => (
                <ReviewLedgerRow key={review.id} {...rowProps(review, "published")} />
              ))}
            </ReviewGroupSection>
            <ReviewGroupSection
              id="reviews-hidden"
              label={t("reviews.group.hidden", { count: groups.hidden })}
            >
              {hidden.map((review) => (
                <ReviewLedgerRow key={review.id} {...rowProps(review, "hidden")} />
              ))}
            </ReviewGroupSection>
          </div>
        </ReviewRowProvider>
      </PublishAllProvider>
    </StaffIntlProvider>
  );
}
