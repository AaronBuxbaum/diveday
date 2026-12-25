import Link from "next/link";
import { StarRating } from "@/components/StarRating";
import { Badge } from "@/components/ui/badge";
import { tapTargetLinkClass } from "@/components/ui/button";
import { LedgerRow } from "@/components/ui/ledger";
import type { ReviewModerationReason, StaffReview } from "@/features/after-the-dive/reviews";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { formatDateTimeTz, formatShortDate } from "@/lib/time/format";
import { ReviewReply } from "./ReviewReply";
import { ReviewRowActions } from "./ReviewRowActions";
import type { ReviewReplyContext } from "./review-reply-context";

/**
 * **One review, in whichever group it belongs to** (ADR 20260827-people-not-lists, decision 3; the
 * language is 20260827-clearwater-surface-language). Today deep-links a single waiting review by
 * its `#review-<id>` anchor, which sits on the row's content block rather than on the `<li>`
 * because `LedgerRow` owns the element and the hairline it carries.
 */

/** The reason codes as words — `src/db` returns codes, the UI picks sentences. */
export type ReviewReasonWords = Record<ReviewModerationReason, StaffMessageKey>;

export type ReviewGroup = "waiting" | "published" | "hidden";

export function ReviewLedgerRow({
  review,
  group,
  shopSlug,
  locale,
  timezone,
  t,
  reasonKeys,
  reasons,
  reply,
  flags = [],
}: {
  review: StaffReview;
  group: ReviewGroup;
  shopSlug: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
  reasonKeys: ReviewReasonWords;
  reasons: readonly { value: string; label: string }[];
  /** The shop's reply: who may write one, signed as whom. Without it the row offers none. */
  reply?: ReviewReplyContext;
  /** What to read twice before publishing (the `review-flags` assist), as words. */
  flags?: readonly string[];
}) {
  const waiting = group === "waiting";
  const ratingOnly =
    group === "published" && !review.comment && flags.length === 0 && !review.isHidden;
  const actions = (
    <ReviewRowActions
      reviewId={review.id}
      isPublished={review.isPublished}
      isHidden={review.isHidden}
      isStandout={review.isStandout}
      /* A bare rating has no words to feature, so there is nothing to
             mark — the same condition this bar has always carried. */
      canStandout={review.isPublished && Boolean(review.comment)}
      crewThanks={review.crewThanksFor ? { ruling: review.crewThanksRuling } : null}
      reasons={reasons}
      moreLabel={t("reviews.rowMoreSrLabel", { name: review.diverName })}
    />
  );
  // A published row's acts are only the "⋯" (Publish is for the rest).
  const actionsBesideStars = ratingOnly || review.isPublished;
  return (
    <LedgerRow as="li" stacked pad="lg" trailing={actionsBesideStars ? undefined : actions}>
      <div id={`review-${review.id}`} className="min-w-0 scroll-mt-24">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <StarRating
            rating={review.rating}
            label={t("reviews.rating", { rating: review.rating })}
            className="shrink-0"
          />
          {actionsBesideStars ? <div className="order-last ms-auto">{actions}</div> : null}
          {review.isStandout && review.isPublished ? (
            <Badge tone="primary" size="sm" className="shrink-0">
              {t("reviews.standout")}
            </Badge>
          ) : null}
        </div>
        {review.comment ? (
          <p
            className={
              waiting
                ? "mt-1 break-words text-base text-pretty"
                : "mt-1 break-words text-sm text-muted text-pretty"
            }
          >
            {review.comment}
          </p>
        ) : null}
        <CrewThanks review={review} t={t} />
        {flags.length > 0 ? (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {flags.map((flag) => (
              <li key={flag}>
                <Badge tone="warning" size="sm">
                  {flag}
                </Badge>
              </li>
            ))}
          </ul>
        ) : null}
        {ratingOnly ? (
          <p className="text-base font-medium">
            <Link
              href={`/shop/${shopSlug}/divers/${review.personId}`}
              className={`${tapTargetLinkClass} text-primary hover:underline`}
            >
              {review.diverName}
            </Link>
          </p>
        ) : null}
        <ReviewMeta
          review={review}
          ratingOnly={ratingOnly}
          shopSlug={shopSlug}
          locale={locale}
          timezone={timezone}
          t={t}
        />
        <HiddenReason
          review={review}
          reasonKeys={reasonKeys}
          locale={locale}
          timezone={timezone}
          t={t}
        />
        {reply && review.isPublished && review.comment ? (
          <ReviewReply
            reviewId={review.id}
            reply={review.replyBody}
            canReply={reply.canReply}
            shopName={reply.shopName}
          />
        ) : null}
      </div>
    </LedgerRow>
  );
}

function CrewThanks({ review, t }: { review: StaffReview; t: StaffTranslator }) {
  if (!review.crewThanksFor) return null;
  return (
    <p className="mt-1 break-words text-xs text-muted text-pretty">
      {t(
        review.crewThanksRuling === "passed"
          ? "reviews.crewThanks"
          : review.crewThanksRuling === "held"
            ? "reviews.crewThanksHeld"
            : "reviews.crewThanksWaiting",
        { name: review.crewThanksFor },
      )}
      {review.crewThanks ? <q className="block">{review.crewThanks}</q> : null}
    </p>
  );
}

function ReviewMeta({
  review,
  ratingOnly,
  shopSlug,
  locale,
  timezone,
  t,
}: {
  review: StaffReview;
  ratingOnly: boolean;
  shopSlug: string;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  return (
    <p className={ratingOnly ? "mt-1 text-sm text-muted" : "mt-1 text-xs text-muted"}>
      {t.rich(ratingOnly ? "reviews.reviewTripMeta" : "reviews.reviewMeta", {
        diverName: review.diverName,
        tripTitle: review.tripTitle,
        date: formatShortDate(review.divedAt, locale, timezone),
        diver: (chunks) => (
          <Link
            href={`/shop/${shopSlug}/divers/${review.personId}`}
            className="font-medium text-primary hover:underline"
          >
            {chunks}
          </Link>
        ),
        trip: (chunks) => (
          <Link
            href={`/shop/${shopSlug}/trips/${review.tripId}`}
            className="font-medium text-primary hover:underline"
          >
            {chunks}
          </Link>
        ),
      })}
    </p>
  );
}

function HiddenReason({
  review,
  reasonKeys,
  locale,
  timezone,
  t,
}: {
  review: StaffReview;
  reasonKeys: ReviewReasonWords;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  if (!review.isHidden || !review.hiddenReason) return null;
  return (
    <p className="mt-1 text-xs text-muted">
      {review.hiddenReasonNote
        ? t("reviews.hiddenReasonWithNote", {
            reason: t(reasonKeys[review.hiddenReason]),
            note: review.hiddenReasonNote,
          })
        : t("reviews.hiddenReason", { reason: t(reasonKeys[review.hiddenReason]) })}
      {review.hiddenAt && review.hiddenBy
        ? ` · ${t("reviews.hiddenMeta", {
            date: formatDateTimeTz(review.hiddenAt, locale, timezone),
            name: review.hiddenBy,
          })}`
        : null}
    </p>
  );
}
