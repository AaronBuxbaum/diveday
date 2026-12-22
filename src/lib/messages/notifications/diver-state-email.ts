import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { reminderActionText } from "@/i18n/reminder-labels";
import type { DiverLocale } from "@/i18n/settings";
import type { ReminderActionCode } from "@/lib/boarding/readiness-summary";
import type { ShopCurrency } from "@/lib/money/money";
import { escapeHtml } from "@/lib/platform/html";
import { type FlySafeResult, flySafeMessageKey } from "@/lib/safety/fly-safe";
import { nowDate } from "@/lib/time/clock";
import {
  formatDateTimeTz,
  formatMoneyCents,
  formatShortDate,
  formatTimeTz,
  formatWeekdayTime,
  isSameCalendarDay,
} from "@/lib/time/format";
import { type MeetingPoint, meetingPointSection } from "./booking-emails";
import { emailButton, type NotificationEmail } from "./email";
import { notificationGreeting } from "./greeting";

/**
 * **The shape every diver message takes: the state in the subject, one sentence,
 * the one link, and the shop's line**, added by `withShopSignOff` in `render.ts`.
 *
 * - `week_out`: the 7-day nudge, `trip_reminder_7d`.
 * - `tonight`: the night-before brief, `trip_reminder_24h`, which also greets, names what is
 *   left, says where to meet and gives the forecast.
 * - `home`: the after-dive recap, `trip_recap`, which greets and thanks.
 * - `fly_safe_correction`: the one line correcting a fly-safe wait, `fly_safe_correction`.
 *
 * A state is a kind, not a field: that keeps the once-per-booking dedup rows exact.
 */
export type DiverStateEmailInput = {
  locale: DiverLocale;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  timezone: string;
} & (
  | ({
      /** The diver's thread (`/ready`), the one link. */
      readinessUrl?: string;
      /** The shop's dock call; the night-before sentence names the dock time (departure minus this). */
      dockCallMinutes?: number;
      /** A medical answer waits on a doctor; the sentence says so instead of counting it. */
      medicalReview?: boolean;
      /** The instant the message is read as sent, for "today" or "tomorrow"; the clock when omitted. */
      now?: Date;
      /** A course session says it starts, where a fun dive sails. */
      courseSession?: boolean;
      /** Whether the reply line is offered (ADR 20260909-reply-keywords): a fact about the channel. */
      replyKeywords?: boolean;
      /** The fly-safe wait in hours, on the night before a diver's last boat (H-20261022-reminder-fly-safe-in); the line is absent without it. */
      flySafeHours?: number;
      flySafeAskCrew?: boolean;
    } & (
      | { state: "week_out"; open: number; balance?: { cents: number; currency: ShopCurrency } }
      | {
          state: "tonight";
          diverName?: string;
          outstanding: ReminderActionCode[];
          meetingPoint?: MeetingPoint;
          forecast?: string;
        }
    ))
  | {
      state: "fly_safe_correction";
    }
  | {
      state: "home";
      /** The diver's recap page (the thread's after-state), the one link. */
      recapUrl: string;
      /** When the diver may fly; the sentence is this fact when it is known. */
      flySafe?: Pick<FlySafeResult, "from" | "hours" | "anchor" | "reason">;
      /** Self-serve opt-out of courtesy email, required on this one. */
      unsubscribeUrl: string;
      /** Who the greeting names; the generic greeting without one. */
      diverName?: string;
      /** The crew's highlight of the day, in the shop's own words. */
      highlight?: string;
    }
);

function nightBeforeSections(
  t: DiverTranslator,
  input: Extract<DiverStateEmailInput, { state: "tonight" }>,
): { text: string; html: string } {
  const todo = input.outstanding.map((code) => reminderActionText(t, code));
  if (input.medicalReview) todo.unshift(t("notifications.tripReminder.medicalReview"));
  const heading = t("notifications.common.outstandingHeading");
  const where = meetingPointSection(t, input.meetingPoint);
  const conditions = input.forecast
    ? `${t("notifications.brief.conditionsLabel")} ${input.forecast}`
    : null;
  return {
    text: `${todo.length > 0 ? `\n\n${heading}\n${todo.map((item) => `- ${item}`).join("\n")}` : ""}${where.text}${conditions ? `\n\n${conditions}` : ""}`,
    html: `${todo.length > 0 ? `<p>${escapeHtml(heading)}</p><ul>${todo.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : ""}${where.html}${conditions ? `<p>${escapeHtml(conditions)}</p>` : ""}`,
  };
}

export function diverStateEmail(input: DiverStateEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);

  if (input.state === "fly_safe_correction") {
    // One sentence, no link: the figure in the diver's inbox no longer
    // applies, and only the crew can give the right one (DAN gives no
    // preflight figure for a dive that took stops, H-20260916-may-diveday-assert-about).
    const sentence = t("notifications.flySafeCorrection.body");
    return {
      subject: t("notifications.flySafeCorrection.subject"),
      text: `${sentence}\n`,
      html: `<p>${escapeHtml(sentence)}</p>`,
    };
  }

  if (input.state === "home") {
    const date = formatShortDate(input.startsAt, input.locale, input.timezone);
    const greeting = notificationGreeting(t, input.diverName);
    const thanks = t("notifications.tripRecap.thanks", {
      tripTitle: input.tripTitle,
      shopName: input.shopName,
      date,
    });
    const highlight = input.highlight?.trim() || null;
    // The fly-safe sentence is the same words the after-state page carries
    // (`flySafeMessageKey`): one fact, read the same way on the page and in
    // the inbox.
    const flySafe = input.flySafe
      ? t(`notifications.tripRecap.${flySafeMessageKey(input.flySafe)}`, {
          when: formatWeekdayTime(input.flySafe.from, input.locale, input.timezone),
          count: input.flySafe.hours,
          shopName: input.shopName,
        })
      : null;
    const paragraphs = [thanks, highlight, flySafe].filter((line): line is string => Boolean(line));
    const label = t("notifications.tripRecap.seeRecap");
    const unsubscribe = t("notifications.common.courtesyUnsubscribe", {
      shopName: input.shopName,
    });
    return {
      subject: t("notifications.tripRecap.subject", {
        shopName: input.shopName,
        tripTitle: input.tripTitle,
      }),
      text: `${[greeting.text, ...paragraphs].join("\n\n")}\n\n${label}:\n${input.recapUrl}\n\n${unsubscribe}:\n${input.unsubscribeUrl}\n`,
      html: `<p>${greeting.html}</p>${paragraphs.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}${emailButton(input.recapUrl, label)}<p><a href="${escapeHtml(input.unsubscribeUrl)}">${escapeHtml(unsubscribe)}</a></p>`,
    };
  }

  const tonight = input.state === "tonight";
  const course = input.courseSession === true;
  const key = tonight ? "day" : "week";
  const suffix = course ? "Course" : "";
  // A message held until the morning of the trip says "today": the day word
  // is the calendar day in the shop's zone, never a fixed "tomorrow".
  const day = isSameCalendarDay(input.startsAt, input.now ?? nowDate(), input.timezone)
    ? "today"
    : "tomorrow";
  // A fun dive names the dock time (the shop's dock call before departure,
  // the glossary's "dock call time"); a course session names no dock and
  // keeps its start.
  const dockAt =
    !course && input.dockCallMinutes !== undefined
      ? new Date(input.startsAt.getTime() - input.dockCallMinutes * 60_000)
      : input.startsAt;
  const values = {
    tripTitle: input.tripTitle,
    when: tonight
      ? formatTimeTz(dockAt, input.locale, input.timezone)
      : formatDateTimeTz(input.startsAt, input.locale, input.timezone),
    open: input.state === "week_out" ? input.open : 0,
    medical: input.medicalReview ? "yes" : "no",
    day,
  };
  const sentence = t(`notifications.tripReminder.${key}Body${suffix}`, values);
  // Under the dock time, the night before the diver's last boat: the rule in
  // hours, never a clock time, because a late boat would make a time wrong
  // (H-20261022-reminder-fly-safe-in). The exact time stays on the thread and the recap.
  const flySafe =
    tonight && input.flySafeHours !== undefined
      ? t("notifications.tripReminder.flySafe", { count: input.flySafeHours })
      : tonight && input.flySafeAskCrew
        ? t("notifications.tripReminder.flySafeAskCrew")
        : null;
  const balance =
    input.state === "week_out" && input.balance && input.readinessUrl
      ? t("notifications.tripReminder.weekBalance", {
          balance: formatMoneyCents(input.balance.cents, input.balance.currency, input.locale),
        })
      : null;
  const label = t("notifications.common.seeWhatsLeft");
  // The reply line is a fact about the channel, not about the state, so it
  // stays under the link on both reminders and nowhere else.
  const keywordOffer = input.replyKeywords ? t("notifications.replyKeyword.offer") : null;
  const link = input.readinessUrl;
  const greeting = input.state === "tonight" ? notificationGreeting(t, input.diverName) : null;
  const brief = input.state === "tonight" ? nightBeforeSections(t, input) : { text: "", html: "" };

  return {
    subject: t(`notifications.tripReminder.${key}Subject${suffix}`, {
      tripTitle: input.tripTitle,
      day,
    }),
    text: `${greeting ? `${greeting.text}\n\n` : ""}${sentence}${flySafe ? `\n\n${flySafe}` : ""}${balance ? `\n\n${balance}` : ""}${brief.text}${link ? `\n\n${label}:\n${link}` : ""}\n${keywordOffer ? `\n${keywordOffer}\n` : ""}`,
    html: `${greeting ? `<p>${greeting.html}</p>` : ""}<p>${escapeHtml(sentence)}</p>${flySafe ? `<p>${escapeHtml(flySafe)}</p>` : ""}${balance ? `<p>${escapeHtml(balance)}</p>` : ""}${brief.html}${link ? emailButton(link, label) : ""}${keywordOffer ? `<p style="font-size: 13px; opacity: 0.8;">${escapeHtml(keywordOffer)}</p>` : ""}`,
  };
}
