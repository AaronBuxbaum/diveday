import type { ReviewModerationReason } from "@/features/after-the-dive/reviews";
import type { StaffMessageKey } from "@/i18n/staff-messages";

/**
 * The reason codes as words. `src/db` returns codes and this picks the
 * sentences, the same division every other domain code on this page follows
 * (ADR 20260731-domain-layer-copy-leaks).
 */
export const REVIEW_REASON_KEYS: Record<ReviewModerationReason, StaffMessageKey> = {
  abusive: "reviews.hideReason.abusive",
  names_a_person: "reviews.hideReason.namesAPerson",
  wrong_subject: "reviews.hideReason.wrongSubject",
  spam: "reviews.hideReason.spam",
  other: "reviews.hideReason.other",
};

/*
 * **This page has no `?notice=` map any more, and nothing here redirects.** The controls now settle
 * in place and report beside themselves (`ReviewRowActions`, `PublishAllStatus`), so the map, the
 * `?published=` count it had to defend against tampering, and the page banner they fed are all gone
 * with the redirects that wrote them.
 */
export const PULSE_NOTICES: Record<string, { tone: "success" | "danger"; key: StaffMessageKey }> = {
  "pulse-addressed": { tone: "success", key: "reviews.notice.pulseAddressed" },
  "pulse-not-authorized": { tone: "danger", key: "reviews.notice.pulseNotAuthorized" },
  error: { tone: "danger", key: "reviews.notice.error" },
  "review-url-saved": { tone: "success", key: "settings.main.notice.reviewUrlSaved" },
  "review-url-invalid": { tone: "danger", key: "settings.main.notice.reviewUrlInvalid" },
};
