import type { ReviewModerationReason } from "@/features/after-the-dive/reviews";
import type { StaffMessageKey } from "@/i18n/staff-messages";

/**
 * The reason codes as words. `src/db` returns codes and this picks the sentences, the same division
 * every other domain code on this page follows (ADR 20260731-domain-layer-copy-leaks).
 */
export const REVIEW_REASON_KEYS: Record<ReviewModerationReason, StaffMessageKey> = {
  abusive: "reviews.hideReason.abusive",
  names_a_person: "reviews.hideReason.namesAPerson",
  wrong_subject: "reviews.hideReason.wrongSubject",
  spam: "reviews.hideReason.spam",
  other: "reviews.hideReason.other",
};

/*
 * **The page's few `?notice=` codes.** The review controls settle in place and report beside
 * themselves (`ReviewRowActions`, `PublishAllStatus`); marking a pulse addressed can take its whole
 * panel away, so that act redirects with a notice instead.
 */
export const PULSE_NOTICES: Record<string, { tone: "success" | "danger"; key: StaffMessageKey }> = {
  "pulse-addressed": { tone: "success", key: "reviews.notice.pulseAddressed" },
  "pulse-not-authorized": { tone: "danger", key: "reviews.notice.pulseNotAuthorized" },
  error: { tone: "danger", key: "reviews.notice.error" },
  "review-url-saved": { tone: "success", key: "settings.main.notice.reviewUrlSaved" },
  "review-url-invalid": { tone: "danger", key: "settings.main.notice.reviewUrlInvalid" },
};
