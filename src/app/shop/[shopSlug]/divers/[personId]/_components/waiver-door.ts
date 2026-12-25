import { guardianCoSignedText } from "@/i18n/guardian-labels";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { waiverRowStateText } from "@/i18n/waiver-labels";
import { calendarDateInTimezone, formatCalendarDate } from "@/lib/time/calendar-date";
import { physicianAnswerDay } from "@/lib/waivers/physician-answer-day";
import type { DiverProfile } from "./shared";
import type { WaiverStanding } from "./waiver-standing";

/** The row's small print, by standing. */
export function waiverDetail(
  diver: DiverProfile,
  t: StaffTranslator,
  locale: string,
  timezone: string,
): string {
  const date = (value: Date) => formatCalendarDate(calendarDateInTimezone(value, timezone), locale);
  if (diver.waiver.state === "signed") {
    // Valid today, gone before the trip: the roster blocks that seat, so the
    // record says why instead of "Good until".
    const goodUntil = t(
      diver.waiver.runsOutBeforeTrip
        ? "divers.stats.waiverRunsOut"
        : "divers.stats.waiverGoodUntil",
      { date: date(diver.waiver.expiresAt) },
    );
    // A minor's release names its co-signer beside the date, so the record
    // says who signed it the same way the roster and the manifest do.
    const guardian = diver.waiver.medical?.guardian;
    return guardian ? `${goodUntil} · ${guardianCoSignedText(t, guardian)}` : goodUntil;
  }
  // Signed and current, by the diver alone, on a day they were a minor (ADR
  // 20260907-guardian-co-signature): the fix is a fresh link, like `lapsed`.
  if (diver.waiver.state === "guardian_missing") {
    return t("divers.stats.waiverGuardianMissing", { date: date(diver.waiver.signedAt) });
  }
  if (diver.waiver.state === "medical_review") {
    return t("divers.stats.waiverHeldSince", { date: date(diver.waiver.at) });
  }
  // The date the answer arrived, not the date the hold started, and worded so it adds a fact rather
  // than repeating the row above it: that row already says "Not cleared", so the only thing left
  // for this line to carry is *when* the shop learned it.
  if (diver.waiver.state === "medical_not_cleared") {
    return notClearedOn(diver.waiver, t, locale, timezone);
  }
  if (diver.waiverRequest === "failed") return t("divers.stats.waiverFailed");
  if (diver.waiver.state === "lapsed") {
    return t("divers.stats.waiverLastSigned", { date: date(diver.waiver.signedAt) });
  }
  // A copied link and a delivered one are different facts, and the card said
  // "Link sent" about both. Nothing left DiveDay when a staffer took the URL.
  if (diver.waiverRequest === "link_copied") return t("divers.stats.waiverLinkCopied");
  if (diver.waiverRequest === "not_signed") return t("divers.stats.waiverSent");
  return t("divers.stats.waiverNotSent");
}

function notClearedOn(
  refusal: Extract<DiverProfile["waiver"], { state: "medical_not_cleared" }>,
  t: StaffTranslator,
  locale: string,
  timezone: string,
): string {
  const day = physicianAnswerDay(
    { at: refusal.declinedAt, evaluatedOn: refusal.evaluatedOn },
    timezone,
  );
  return t("divers.stats.waiverNotClearedOn", { date: formatCalendarDate(day, locale) });
}

/**
 * **The closed door's one fact: where the release stands, and until when.** A state with a date
 * carries it; the ones without one are already whole sentences: "Not signed" needs no "· Not sent"
 * after it, and a minor's solo signature states its own problem.
 */
export function waiverSummary(
  diver: DiverProfile,
  t: StaffTranslator,
  locale: string,
  timezone: string,
  { state, sealFailed, overriddenReferralAt, earlierRefusal }: WaiverStanding,
): string {
  if (diver.waiver.state === "medical_not_cleared") {
    return [
      waiverRowStateText(t, "medical_not_cleared"),
      notClearedOn(diver.waiver, t, locale, timezone),
      sealFailed ? waiverRowStateText(t, "seal_failed") : null,
      diver.waiverRequest === "failed" ? t("divers.stats.waiverFailed") : null,
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const text = waiverRowStateText(t, state);
  // A changed release is one plain fact; its dates would say "Signed" again.
  if (state === "seal_failed") return text;
  const date = (value: Date) => formatCalendarDate(calendarDateInTimezone(value, timezone), locale);
  if (diver.waiver.state === "signed") {
    const dated = `${text} · ${t(
      diver.waiver.runsOutBeforeTrip
        ? "divers.stats.waiverRunsOut"
        : "divers.stats.waiverGoodUntil",
      { date: date(diver.waiver.expiresAt) },
    )}`;
    // A minor's release names its co-signer on the closed door too: a current waiver with nothing
    // to do is a plain row, and this is the one place the record says who signed it with them.
    const guardian = diver.waiver.medical?.guardian;
    const goodUntil = guardian ? `${dated} · ${guardianCoSignedText(t, guardian)}` : dated;
    // **A referral the current signature replaced instead of answering**
    //. "Signed · Good until …" is true and, on its own, the
    // wrong thing to read across a counter: the release standing today stands
    // on a questionnaire the diver re-answered clean after a physician was
    // asked. The closed door is where a staffer decides whether to open it at
    // all, so the door has to carry it.
    // A physician's "no" on an earlier release rides the door the same way
    //: the release standing today cleared the diver without one.
    if (earlierRefusal) {
      return `${goodUntil} · ${t("divers.stats.waiverEarlierRefusal", { date: formatCalendarDate(physicianAnswerDay(earlierRefusal, timezone), locale) })}`;
    }
    return overriddenReferralAt
      ? `${goodUntil} · ${t("divers.stats.waiverReferralOpen", { date: date(overriddenReferralAt) })}`
      : goodUntil;
  }
  if (diver.waiver.state === "medical_review") {
    return `${text} · ${t("divers.stats.waiverHeldSince", { date: date(diver.waiver.at) })}`;
  }
  if (diver.waiver.state === "lapsed") {
    // The expired word, not `text`: a failed send turns `state` into "failed", whose word is "Not
    // signed", and "Not signed · Last signed …" contradicts itself. The failure rides along, since
    // the door is now the only status line the group draws.
    const lastSigned = `${waiverRowStateText(t, "lapsed")} · ${t("divers.stats.waiverLastSigned", { date: date(diver.waiver.signedAt) })}`;
    return state === "failed" ? `${lastSigned} · ${t("divers.stats.waiverFailed")}` : lastSigned;
  }
  if (state === "failed") return `${text} · ${t("divers.stats.waiverFailed")}`;
  if (diver.waiver.state === "guardian_missing") return text;
  if (diver.waiverRequest === "link_copied") return t("divers.stats.waiverLinkCopied");
  if (diver.waiverRequest === "not_signed") return t("divers.stats.waiverSent");
  return text;
}
