import type { DateInterestRow } from "@/db/bookings/interest-dates";
import type { StaffMessageKey, StaffTranslator } from "@/i18n/staff-messages";
import { formatMoneyScanned, formatShortDate } from "@/lib/time/format";
import type { CourseInquiryExperience } from "@/lib/training/course-inquiry";

/**
 * Where a diver is up to, in staff words. `src/db` returns the code and this
 * picks the sentence (ADR 20260731-domain-layer-copy-leaks).
 */
const EXPERIENCE_KEYS: Record<CourseInquiryExperience, StaffMessageKey> = {
  never: "requests.experience.never",
  tried: "requests.experience.tried",
  certified: "requests.experience.certified",
  lapsed: "requests.experience.lapsed",
};

/** One quiet fact of a request; `whole` never wraps inside itself, `desktop` leaves a phone's line. */
type RequestFact = { text: string; whole: boolean; desktop?: boolean };

export function requestFacts(
  request: DateInterestRow,
  { locale, timezone, t }: { locale: string; timezone: string; t: StaffTranslator },
): RequestFact[] {
  // The row's quiet facts, in planning order: how many of them, where they are up to, why they are
  // filed here, and how long the interest has been sitting.
  const experienceFact = request.experienceLevel
    ? t(EXPERIENCE_KEYS[request.experienceLevel])
    : null;
  return [
    // A private charter asks for the boat, not a seat.
    request.charter ? { text: t("requests.charter"), whole: true } : null,
    request.charterQuoteCents !== null && request.charterQuoteCurrency
      ? {
          text: t("requests.charterQuoted", {
            amount: formatMoneyScanned(
              request.charterQuoteCents,
              request.charterQuoteCurrency,
              locale,
            ),
          }),
          whole: true,
        }
      : null,
    // A reply that was claimed and never settled: the request reads replied, and
    // nothing says the diver may not have it.
    request.replyUnsettled ? { text: t("requests.replyUnsettled"), whole: false } : null,
    request.partySize
      ? { text: t("requests.divers", { count: request.partySize }), whole: true }
      : null,
    experienceFact ? { text: experienceFact, whole: false } : null,
    request.dateFlexible ? { text: t("requests.flexible"), whole: true } : null,
    // When they asked is the desk's sorting fact; a phone reads who and what.
    {
      text: t("requests.askedOn", { date: formatShortDate(request.askedAt, locale, timezone) }),
      whole: true,
      desktop: true,
    },
  ].filter((fact): fact is RequestFact => fact !== null);
}
