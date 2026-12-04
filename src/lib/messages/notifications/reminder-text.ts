import { diverTranslator } from "@/i18n/messages";
import { reminderActionText } from "@/i18n/reminder-labels";
import type { DiverLocale } from "@/i18n/settings";
import type { ReminderActionCode } from "@/lib/boarding/readiness-summary";
import { formatShortDate, formatTimeRangeTz } from "@/lib/time/format";
import type { CourseLearningMaterial } from "@/lib/training/courses";
import type { MeetingPoint } from "@/lib/trips/meeting-point";
import { type BriefConditions, type BriefUnits, forecastText } from "./night-before-brief";

// i18n-exempt-file: the terminal renderer for the trip-reminder text, on the
// same footing as `./desk-notes.ts`.

/** The night-before brief's conditions line, in the diver's language; null when the crew wrote none. */
export function reminderForecast(
  locale: DiverLocale,
  conditions: BriefConditions,
  units: BriefUnits,
): string | null {
  return forecastText(diverTranslator(locale), locale, conditions, units);
}

/**
 * A short text; the email carries the full detail and the link. **An SMS is the
 * short form**: who, when, the dock time, where to meet, the
 * trip-prep link, LATE and STOP, three GSM-7 parts at most. The conditions, who
 * to text, and the to-do list are the email's and WhatsApp's; an SMS names the
 * to-do only when it has no link to the page that lists it.
 * Resolved against the recipient's own locale, the same as the email that
 * accompanies it (docs ADR 20260731-per-person-notification-locale) — no
 * downstream renderer picks words for a sent text, so this terminal renderer
 * composes its own (docs ADR 20260731-notification-locale);
 * `src/features/messages/reminders.ts` decides who is reminded and hands over the facts.
 */
export function reminderSmsBody(
  locale: DiverLocale,
  input: {
    shopName: string;
    tripTitle: string;
    startsAt: Date;
    endsAt: Date;
    timezone: string;
    lead: "week" | "day";
    dockCallMinutes: number;
    outstanding: ReminderActionCode[];
    medicalReview: boolean;
    forecast?: string | null;
    whoToText?: string | null;
    /** Whether this body may end with the reply line (ADR 20260909-reply-keywords). */
    replyKeywords?: boolean;
    /**
     * Unfinished course materials (ADR 20261008-course-learning-materials).
     * Their own clause under the materials heading, never the boarding to-do:
     * the eLearning is not something the boat checks.
     */
    materials?: CourseLearningMaterial[];
    /** A course session: it starts rather than sails, and names no dock. */
    courseSession?: boolean;
    /**
     * The departure's dive mode (`trips.dive_mode`). Only a boat leaves
     * without anyone, so only a boat's day-before text teaches LATE.
     */
    diveMode?: "boat" | "shore" | "pool";
    /**
     * Where to go, short form: the label and the address, no landmark or
     * parking (ux review 2026-10-11, item 4). The email carries the rest.
     */
    meetingPoint?: MeetingPoint;
    /**
     * The diver's own trip prep (ux review 2026-10-11, item 6): a phone-only
     * diver had no way to reach the page that says what is left.
     */
    readinessUrl?: string;
  },
): string {
  const t = diverTranslator(locale);
  // `replyKeywords` is the WhatsApp body: a chat bubble bills nothing per part.
  const roomy = input.replyKeywords === true;
  const linked = Boolean(input.readinessUrl);
  const when =
    input.lead === "week" ? t("notifications.sms.whenWeek") : t("notifications.sms.whenDay");
  const date = formatShortDate(input.startsAt, locale, input.timezone);
  const time = formatTimeRangeTz(input.startsAt, input.endsAt, locale, input.timezone);
  const conditions =
    roomy && input.lead === "day" && input.forecast
      ? ` ${t("notifications.brief.conditionsLabel")} ${input.forecast}`
      : "";
  // Name the diver's own outstanding items rather than a generic nudge.
  const todo = input.outstanding.map((code) => reminderActionText(t, code));
  if (input.medicalReview) todo.push(t("notifications.sms.medicalReviewNote"));
  const todoText =
    todo.length && (roomy || !linked)
      ? ` ${t("notifications.common.outstandingHeading")} ${todo.join("; ")}.`
      : "";
  // A phone-only student has no email to click through, so the text carries
  // the first material's own https link. The readiness link has its own clause
  // below, once, for every diver.
  const materials = input.materials ?? [];
  const names = materials.map((material) => material.name).join("; ");
  const firstLink = materials.find((material) => material.url)?.url;
  const materialsText =
    materials.length === 0 || (!roomy && linked)
      ? ""
      : ` ${
          firstLink
            ? t("notifications.sms.materialsWithLink", { names, url: firstLink })
            : t("notifications.sms.materials", { names })
        }`;
  const meet = input.meetingPoint
    ? ` ${t("trip.calendarMeetingPoint", {
        place: [input.meetingPoint.label, input.meetingPoint.address].filter(Boolean).join(", "),
      })}`
    : "";
  // No short link (#2449): the length is the words, not the URL, and the
  // transport folds the typography that forced UCS-2 (`smsPlainText`).
  // The same capability the email's button carries, minted once per reminder:
  // it goes only to this seat's own phone, as the email goes to its own inbox.
  const ready = input.readinessUrl
    ? ` ${t("notifications.sms.readyLink", { url: input.readinessUrl })}`
    : "";
  const contact =
    roomy && input.lead === "day" && input.whoToText
      ? ` ${t("notifications.sms.contact", { phone: input.whoToText })}`
      : "";
  const body = input.courseSession
    ? t("notifications.sms.courseBody", {
        shopName: input.shopName,
        tripTitle: input.tripTitle,
        when,
        date,
        time,
      })
    : t("notifications.sms.body", {
        shopName: input.shopName,
        tripTitle: input.tripTitle,
        when,
        date,
        time,
        minutes: input.dockCallMinutes,
      });
  // **The night-before brief's text teaches LATE** (J3): both of the channels a text can
  // leave on hear it — WhatsApp through the reply keywords, platform SMS
  // through `/api/webhooks/sms` — and the morning of a boat is the one time a
  // diver needs it. Only on a boat (`dive_mode`), whatever else it is: a
  // shore or pool day has no departure to hold, and a course session at sea
  // does.
  const late =
    input.lead === "day" && input.diveMode === "boat"
      ? ` ${t("notifications.replyKeyword.lateOffer")}`
      : "";
  // Last, and only on a channel that can hear the answer.
  const keywords = input.replyKeywords ? ` ${t("notifications.replyKeyword.offer")}` : "";
  return `${body}${conditions}${meet}${todoText}${materialsText}${ready}${contact}${late}${keywords}`;
}
