import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { escapeHtml } from "@/lib/platform/html";
import { formatShortDate } from "@/lib/time/format";
import type { NotificationEmail } from "./email";
import { notificationGreeting } from "./greeting";

// i18n-exempt-file: the terminal renderer for the held-seat note (#2691), on
// the same footing as `./course-certified.ts`: no React component picks words
// for a sent message, so this resolves its own text through `diverTranslator`
// in the recipient's locale, and every dynamic value is escaped for the html.

export type SeatAlreadyHeldInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  timezone: string;
};

/**
 * "Someone tried to book Two-Tank Reef with this address. You already hold a
 * seat on it, so nothing changed." Names the seat the reader already holds and
 * nothing about anyone else's: not the party the attempt was for.
 */
export function seatAlreadyHeldEmail(input: SeatAlreadyHeldInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const key = "notifications.seatAlreadyHeld.body";
  const body = t(key, {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
    date,
  });
  const bodyHtml = t(key, {
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
    date: escapeHtml(date),
  });
  return {
    subject: t("notifications.seatAlreadyHeld.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>`,
  };
}

export type PartyNotBookedInput = {
  locale: DiverLocale;
  leadName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  timezone: string;
};

/**
 * "Your party for Two-Tank Reef couldn’t be booked together, so nothing was
 * booked. To try again, book each person on their own." To the lead of a party
 * the data layer rolled back (#2691). Never says why: the lead's address is
 * whatever was typed, so a reason would tell a prober that a member holds a
 * seat (security review).
 */
export function partyNotBookedEmail(input: PartyNotBookedInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.leadName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const body = t("notifications.partyNotBooked.body", {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
    date,
  });
  const bodyHtml = t("notifications.partyNotBooked.body", {
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
    date: escapeHtml(date),
  });
  return {
    subject: t("notifications.partyNotBooked.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>`,
  };
}
