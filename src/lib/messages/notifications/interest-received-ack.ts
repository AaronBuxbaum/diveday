import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { deskTimeOn } from "@/lib/messages/desk-hours";
import { displayStoredPhone } from "@/lib/people/forgiving-fields";
import { escapeHtml } from "@/lib/platform/html";
import { type CalendarDate, formatCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { formatTime } from "@/lib/time/format";
import type { NotificationEmail } from "./email";

// i18n-exempt-file: the terminal renderer for a date request's acknowledgment
// (third UX review, item 13), on the same footing as `./desk-notes.ts`: it
// resolves its own text through `diverTranslator` in the recipient's locale
// and escapes every dynamic value for the html body.

export type InterestReceivedAckInput = {
  locale: DiverLocale;
  shopName: string;
  /** The course the request named, in the shop's own words; absent for a dive request. */
  courseTitle?: string;
  preferredDate?: CalendarDate;
  alternateDate?: CalendarDate;
  /** The shop's own number, when it lists one. */
  shopPhone?: string;
  /** The desk's hours, only once the shop has confirmed them. */
  deskHours?: { opensMinute: number; closesMinute: number };
  timezone: string;
};

/**
 * The shop's acknowledgment of a request: what they asked about, that nothing
 * is held yet, the dates they named, and how to reach the shop sooner. The
 * subject already says the shop has it, so the body never says it again.
 *
 * **Nothing the diver typed is echoed back.** The address is unverified and
 * the form is public, so a name, an interest or a message here would let a
 * stranger send any text to any inbox under a shop's name. Only the shop's
 * own words (the course title, its phone, its hours) and the two dates, which
 * are parsed calendar days, reach the message.
 */
export function interestReceivedAckEmail(input: InterestReceivedAckInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const lines: string[] = [];
  lines.push(
    input.courseTitle
      ? t("notifications.inquiryReceived.course", { course: input.courseTitle })
      : t("notifications.inquiryReceived.dive"),
  );
  if (input.preferredDate) {
    const first = formatCalendarDate(input.preferredDate, input.locale);
    lines.push(
      input.alternateDate
        ? t("notifications.inquiryReceived.datesTwo", {
            date: first,
            alternate: formatCalendarDate(input.alternateDate, input.locale),
          })
        : t("notifications.inquiryReceived.dateOne", { date: first }),
    );
  }
  lines.push(t("notifications.inquiryReceived.reply"));
  if (input.shopPhone) {
    lines.push(
      t("notifications.inquiryReceived.call", { phone: displayStoredPhone(input.shopPhone) }),
    );
  }
  if (input.deskHours) {
    const now = nowDate();
    const at = (minute: number) =>
      formatTime(deskTimeOn(minute, now, input.timezone), input.locale, input.timezone);
    lines.push(
      t("shopChrome.deskHours", {
        opens: at(input.deskHours.opensMinute),
        closes: at(input.deskHours.closesMinute),
      }),
    );
  }
  const subject = t("notifications.inquiryReceived.subject", { shopName: input.shopName });
  return {
    subject,
    text: `${lines.join("\n\n")}\n`,
    html: lines.map((line) => `<p>${escapeHtml(line)}</p>`).join(""),
  };
}
