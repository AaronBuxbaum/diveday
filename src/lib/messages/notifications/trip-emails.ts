import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { escapeHtml } from "@/lib/platform/html";
import {
  formatDateTimeTz,
  formatMoneyCents,
  formatShortDate,
  formatTimeTz,
} from "@/lib/time/format";
import {
  dockCallPhrase,
  type MeetingPoint,
  meetingPointSection,
  whenLines,
} from "./booking-emails";
import { emailButton, type NotificationEmail } from "./email";
import { notificationGreeting } from "./greeting";

// i18n-exempt-file: the terminal renderer for outbound email — no downstream
// React component picks words for a sent message, so this file resolves its
// own text via diverTranslator against the recipient shop's locale rather
// than returning a code (docs ADR 20260731-notification-locale). Every
// dynamic value (names, titles, free text) is still escaped for the html
// body exactly as before; only the surrounding words are now translated.

export type TripConditionsHoldEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  timezone: string;
  conditionsSummary?: string | null;
  tripUrl: string;
};

export function tripConditionsHoldEmail(input: TripConditionsHoldEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const detail = input.conditionsSummary?.trim();
  const body = t("notifications.tripConditionsHold.body", {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
    date,
  });
  const bodyHtml = t("notifications.tripConditionsHold.body", {
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
    date: escapeHtml(date),
  });
  const crewNoteLabel = t("notifications.tripConditionsHold.crewNoteLabel");
  const detailText = detail ? `\n\n${crewNoteLabel} ${detail}` : "";
  const detailHtml = detail ? `<p><strong>${crewNoteLabel}</strong> ${escapeHtml(detail)}</p>` : "";
  const seeUpdate = t("notifications.tripConditionsHold.seeUpdate");

  return {
    subject: t("notifications.tripConditionsHold.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}${detailText}\n\n${seeUpdate}:\n${input.tripUrl}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${detailHtml}${emailButton(input.tripUrl, seeUpdate)}`,
  };
}

export function tripGoingEmail(input: TripConditionsHoldEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const facts = {
    tripTitle: input.tripTitle,
    date: formatShortDate(input.startsAt, input.locale, input.timezone),
    time: formatTimeTz(input.startsAt, input.locale, input.timezone),
  };
  const body = t("notifications.tripGoing.body", facts);
  const bodyHtml = t("notifications.tripGoing.body", {
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
    date: escapeHtml(facts.date),
    time: escapeHtml(facts.time),
  });
  const seeTrip = t("notifications.tripGoing.seeTrip");
  return {
    subject: t("notifications.tripGoing.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n\n${seeTrip}:\n${input.tripUrl}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${emailButton(input.tripUrl, seeTrip)}`,
  };
}

export type TripMinimumNotMetEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  timezone: string;
  minimumBookings: number;
  bookedCount: number;
  /** What happened to this seat's money; absent only on a pre-refund retry. */
  paymentStory?: "none" | "refunded" | "refund_owed" | "credit_returned";
  scheduleUrl: string;
};

/**
 * "This one did not fill." The message a diver gets when a departure they
 * booked is cancelled by the minimum-head-count sweep.
 *
 * It says the numbers. A cancellation with no reason reads as a shop that
 * changed its mind; "we run this one with at least 4 divers and had 2 by the
 * moment we said we'd decide" reads as the promise the booking page made,
 * kept — and it is the difference between a diver who books the next one and a
 * diver who books somewhere else.
 *
 * It also says what happened to the money, because now something has: a machine
 * cancelling a paid seat at 4 AM refunds it in the same pass
 * (ADR 20260813-shop-cancellation-refunds-itself). A diver holding a captured
 * charge for a departure the shop called off must not have to ask.
 */
export function tripMinimumNotMetEmail(input: TripMinimumNotMetEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const params = {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
    date,
    minimum: input.minimumBookings,
    booked: input.bookedCount,
  };
  const body = t("notifications.tripMinimumNotMet.body", params);
  const bodyHtml = t("notifications.tripMinimumNotMet.body", {
    ...params,
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
    date: escapeHtml(date),
  });
  const findAnother = t("notifications.tripMinimumNotMet.findAnother");
  // Nothing captured means nothing to say: a diver who never paid does not need
  // a paragraph about money (design/principles.md #9 — never render "None" as a
  // status). A pre-refund retry carries no code and reads the same way.
  const money =
    input.paymentStory === "credit_returned"
      ? t("notifications.tripMinimumNotMet.moneyCreditReturned")
      : input.paymentStory === "refunded"
        ? t("notifications.tripMinimumNotMet.moneyRefunded")
        : input.paymentStory === "refund_owed"
          ? t("notifications.tripMinimumNotMet.moneyRefundOwed", { shopName: input.shopName })
          : null;
  return {
    subject: t("notifications.tripMinimumNotMet.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n${money ? `\n${money}\n` : ""}\n${findAnother}:\n${input.scheduleUrl}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${money ? `<p>${escapeHtml(money)}</p>` : ""}${emailButton(input.scheduleUrl, findAnother)}`,
  };
}

export type BookingCancelledEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  timezone: string;
  cancelledBy: "diver" | "shop";
  money:
    | { story: "none" | "forfeit" | "shop_will_follow_up" | "credit_returned" }
    | { story: "refunded"; amountCents: number; currency: string };
  /** A party lead's cancel: seats that went with it and seats that stayed booked. */
  party?: { cancelled: number; stayed: number };
  scheduleUrl: string;
};

/**
 * "Your booking is canceled", one seat at a time: the diver canceled it from
 * their trip-prep link, or the shop took it off the roster. It names the trip
 * and says what happened to the money in one sentence: the amount on its way
 * back, that the shop's policy keeps it, or that the shop will be in touch.
 * A diver who never paid reads nothing about money (design/principles.md #9).
 */
export function bookingCancelledEmail(input: BookingCancelledEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const bodyKey =
    input.cancelledBy === "diver"
      ? "notifications.bookingCancelled.bodyByDiver"
      : "notifications.bookingCancelled.bodyByShop";
  const body = t(bodyKey, { shopName: input.shopName, tripTitle: input.tripTitle, date });
  const bodyHtml = t(bodyKey, {
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
    date: escapeHtml(date),
  });
  const money =
    input.money.story === "credit_returned"
      ? t("notifications.bookingCancelled.moneyCreditReturned")
      : input.money.story === "refunded"
        ? t("notifications.bookingCancelled.moneyRefunded", {
            amount: formatMoneyCents(input.money.amountCents, input.money.currency, input.locale),
          })
        : input.money.story === "forfeit"
          ? t("notifications.bookingCancelled.moneyForfeit", { shopName: input.shopName })
          : input.money.story === "shop_will_follow_up"
            ? t("notifications.bookingCancelled.moneyFollowUp", { shopName: input.shopName })
            : null;
  // A lead's party, said in counts: the seats that went with theirs, and,
  // separately, the ones that stay booked because their own diver has them.
  const partyLines = [
    input.party && input.party.cancelled > 0
      ? t("notifications.bookingCancelled.partyCancelled", { count: input.party.cancelled })
      : null,
    input.party && input.party.stayed > 0
      ? t("notifications.bookingCancelled.partyStayed", { count: input.party.stayed })
      : null,
  ].filter((line): line is string => line !== null);
  const findAnother = t("notifications.bookingCancelled.findAnother");
  return {
    subject: t("notifications.bookingCancelled.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n${partyLines.map((line) => `\n${line}\n`).join("")}${money ? `\n${money}\n` : ""}\n${findAnother}:\n${input.scheduleUrl}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${partyLines.map((line) => `<p>${escapeHtml(line)}</p>`).join("")}${money ? `<p>${escapeHtml(money)}</p>` : ""}${emailButton(input.scheduleUrl, findAnother)}`,
  };
}

export type TripBlowoutEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  timezone: string;
  /** Weather unless the shop cancelled a repeating trip's upcoming dates together. */
  cause?: "weather" | "run_ended";
  /** Codes, not amounts — see the kind's schema (docs ADR 20260804-blowout-cascade). */
  paymentStory: "none" | "deposit" | "paid" | "refunded" | "refund_owed" | "credit_returned";
  /** Soonest-first, admission-filtered for this diver; empty is a real answer. */
  alternatives: { title: string; startsAt: Date; bookingUrl: string }[];
  scheduleUrl: string;
};

/**
 * Which sentence a money code gets. `paid`/`deposit` are the pre-refund codes —
 * only a message queued before ADR 20260813-shop-cancellation-refunds-itself
 * still carries one, and it keeps the wording it was written with.
 */
function blowoutMoneyKey(
  story: TripBlowoutEmailInput["paymentStory"],
):
  | "notifications.tripBlowout.moneyNone"
  | "notifications.tripBlowout.moneyPaid"
  | "notifications.tripBlowout.moneyDeposit"
  | "notifications.tripBlowout.moneyRefunded"
  | "notifications.tripBlowout.moneyRefundOwed"
  | "notifications.tripBlowout.moneyCreditReturned" {
  switch (story) {
    case "credit_returned":
      return "notifications.tripBlowout.moneyCreditReturned";
    case "refunded":
      return "notifications.tripBlowout.moneyRefunded";
    case "refund_owed":
      return "notifications.tripBlowout.moneyRefundOwed";
    case "paid":
      return "notifications.tripBlowout.moneyPaid";
    case "deposit":
      return "notifications.tripBlowout.moneyDeposit";
    default:
      return "notifications.tripBlowout.moneyNone";
  }
}

/**
 * The blow-out cascade message: the cancellation in one sentence, the diver's
 * money story, and the alternatives they actually qualify for as plain links
 * to the public booking pages. No alternatives degrades to a pointer at the
 * schedule — a diver whose cards fit nothing this month still deserves the
 * same prompt, honest message as everyone else on the roster.
 */
export function tripBlowoutEmail(input: TripBlowoutEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  // A run the shop stopped is not the weather, and the diver is told which.
  const bodyKey =
    input.cause === "run_ended"
      ? "notifications.tripBlowout.bodyRunEnded"
      : "notifications.tripBlowout.body";
  const body = t(bodyKey, {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
    date,
  });
  const bodyHtml = t(bodyKey, {
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
    date: escapeHtml(date),
  });
  const money = t(blowoutMoneyKey(input.paymentStory), { shopName: input.shopName });
  const seeSchedule = t("notifications.tripBlowout.seeSchedule");

  if (input.alternatives.length === 0) {
    const noAlternatives = t("notifications.tripBlowout.noAlternatives");
    return {
      subject: t("notifications.tripBlowout.subject", { tripTitle: input.tripTitle }),
      text: `${greeting.text}\n\n${body}\n\n${money}\n\n${noAlternatives}\n${seeSchedule}:\n${input.scheduleUrl}\n`,
      html: `<p>${greeting.html}</p><p>${bodyHtml}</p><p>${escapeHtml(money)}</p><p>${escapeHtml(noAlternatives)}</p>${emailButton(input.scheduleUrl, seeSchedule)}`,
    };
  }

  const intro = t("notifications.tripBlowout.alternativesIntro");
  const lines = input.alternatives.map((alternative) => ({
    label: t("notifications.tripBlowout.alternativeLine", {
      title: alternative.title,
      when: formatDateTimeTz(alternative.startsAt, input.locale, input.timezone),
    }),
    url: alternative.bookingUrl,
  }));
  const listText = lines.map((line) => `- ${line.label}\n  ${line.url}`).join("\n");
  const listHtml = `<ul>${lines
    .map((line) => `<li><a href="${escapeHtml(line.url)}">${escapeHtml(line.label)}</a></li>`)
    .join("")}</ul>`;

  return {
    subject: t("notifications.tripBlowout.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n\n${money}\n\n${intro}\n${listText}\n\n${seeSchedule}:\n${input.scheduleUrl}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p><p>${escapeHtml(money)}</p><p>${escapeHtml(intro)}</p>${listHtml}${emailButton(input.scheduleUrl, seeSchedule)}`,
  };
}

type TripRescheduledEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  previousStartsAt: Date;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  /** Absent on a course session, which names no dock. */
  dockCallMinutes?: number;
  /** Present only when the meeting point moved with the time. */
  meetingPoint?: MeetingPoint;
  readinessUrl?: string;
  /** The seat moved to another departure, rather than the departure moving. */
  seatMovedAt?: Date;
};

/**
 * **"Your departure moved"**: the new date and time, the meeting point only
 * when it moved too, and the diver's own trip prep. Delivery history is not
 * tracked per seat, so a prior schedule is never presented as one the diver
 * received.
 */
export function tripRescheduledEmail(input: TripRescheduledEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const title = escapeHtml(input.tripTitle);
  const when = whenLines(input);
  // Only the meeting point moved (#2443): the same message without the old
  // time, led by the place.
  // A seat moved to another departure is never a place-only notice.
  const placeOnly =
    !input.seatMovedAt && input.previousStartsAt.getTime() === input.startsAt.getTime();
  const bodyKey = input.seatMovedAt
    ? "notifications.tripRescheduled.seatBody"
    : placeOnly
      ? "notifications.tripRescheduled.placeBody"
      : "notifications.tripRescheduled.body";
  const body = t(bodyKey, { tripTitle: input.tripTitle });
  const bodyHtml = t(bodyKey, { tripTitle: `<strong>${title}</strong>` });
  const dockNote =
    input.dockCallMinutes === undefined
      ? null
      : t("notifications.tripReminder.dockNote", {
          dock: dockCallPhrase(t, input.dockCallMinutes),
        });
  const movedToo =
    input.meetingPoint && !placeOnly ? t("notifications.tripRescheduled.meetingPointMoved") : null;
  const where = meetingPointSection(t, input.meetingPoint);
  const cantMakeIt = placeOnly ? null : t("notifications.tripRescheduled.cantMakeIt");
  const seeWhatsLeft = t("notifications.common.seeWhatsLeft");
  const readyText = input.readinessUrl ? `\n\n${seeWhatsLeft}:\n${input.readinessUrl}\n` : "\n";
  const readyHtml = input.readinessUrl ? emailButton(input.readinessUrl, seeWhatsLeft) : "";
  return {
    subject: t(
      placeOnly
        ? "notifications.tripRescheduled.placeSubject"
        : "notifications.tripRescheduled.subject",
      { tripTitle: input.tripTitle },
    ),
    text: `${greeting.text}\n\n${body}\n\n${when.text}${dockNote ? `\n\n${dockNote}` : ""}${movedToo ? `\n\n${movedToo}` : ""}${where.text}${cantMakeIt ? `\n\n${cantMakeIt}` : ""}${readyText}`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${when.html}${dockNote ? `<p>${escapeHtml(dockNote)}</p>` : ""}${movedToo ? `<p>${escapeHtml(movedToo)}</p>` : ""}${where.html}${cantMakeIt ? `<p>${escapeHtml(cantMakeIt)}</p>` : ""}${readyHtml}`,
  };
}
