import { deskPaymentSentence } from "@/i18n/desk-payment-labels";
import type { DiverTranslator } from "@/i18n/messages";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import type { DeskPayment } from "@/lib/money/desk-payment";
import { escapeHtml } from "@/lib/platform/html";
import { openMapsUrl } from "@/lib/sites/maps";
import {
  formatDateTimeTz,
  formatMoneyCents,
  formatShortDate,
  formatTimeRangeTz,
} from "@/lib/time/format";
import { type CourseLearningMaterial, isLearningMaterialLink } from "@/lib/training/courses";
import { emailButton, emailPanel, type NotificationEmail } from "./email";
import { notificationGreeting } from "./greeting";

// i18n-exempt-file: the terminal renderer for outbound email — no downstream
// React component picks words for a sent message, so this file resolves its
// own text via diverTranslator against the recipient shop's locale rather
// than returning a code (docs ADR 20260731-notification-locale). Every
// dynamic value (names, titles, free text) is still escaped for the html
// body exactly as before; only the surrounding words are now translated.

type BookingConfirmationEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  /** Minutes before departure to be at the dock; the shop's call, default 30. */
  dockCallMinutes?: number;
  /** A course session: the words say arrive and first day, never boat, dock or sail. */
  courseSession?: boolean;
  /** The diver's readiness page, so a closed tab never loses it. */
  readinessUrl?: string;
  /** The thread's Sign step this confirmation carries as its first step, when one is owed. */
  waiverUrl?: string;
  /** The shop's configured packing suggestions (`shops.packingList`). */
  packingList?: string[];
  /** The shop also suggests a logbook (`shops.packing_logbook`), said in the diver's language. */
  packingLogbook?: boolean;
  /** A course session's learning materials, already read through `readLearningMaterials`. */
  learningMaterials?: CourseLearningMaterial[];
  /** The eLearning code the shop handed this student, shown with the materials. */
  elearningCode?: string;
  /** Where to go (`meetingPointOf`), drawn as its own panel. */
  meetingPoint?: MeetingPoint;
  /** The departure's public `.ics`, for "Add to calendar". */
  calendarUrl?: string;
  /** This seat's money as the booking form showed it. */
  money?: ConfirmationMoney;
  /** What the party's card checkout settled, as Stripe reported it (#2447). */
  partyPaid?: { amountCents: number; currency: string; seats: number };
  /** When free cancellation closes, in the shop's zone. */
  freeCancellationUntil?: Date;
};

/** Where to go, as a message carries it (`meetingPointForMessage`). */
export type MeetingPoint = {
  label: string;
  address?: string | null;
  landmark?: string | null;
  parking?: string | null;
  mapQuery?: string | null;
};

/**
 * A seat's money, or the party's (`seats` > 1), minor units and an ISO
 * currency (`seatMoneyTerms`, `partyMoneyTerms`).
 */
type ConfirmationMoney = (
  | { due: "at_shop"; amountCents: number; currency: string; deskPayment?: DeskPayment }
  | { due: "online"; amountCents: number; currency: string }
  | { due: "deposit"; depositCents: number; balanceCents: number; currency: string }
) & { seats?: number };

/** "30 minutes" today, whatever the shop set otherwise. */
export function dockCallPhrase(t: DiverTranslator, dockCallMinutes: number | undefined): string {
  return t("notifications.common.dockCallMinutes", { minutes: dockCallMinutes ?? 30 });
}

/**
 * **Where to go** (ux review 2026-10-11, items 4 and 27): the meeting point,
 * its address, the landmark and the parking note, and a link to a maps app —
 * the panel the public trip page and `/ready` already draw, carried into the
 * mail the diver actually has open at the dock. The map link is built here
 * from the query, never passed in, so only a maps URL can become this `href`.
 */
export function meetingPointSection(t: DiverTranslator, point: MeetingPoint | undefined) {
  if (!point) return { text: "", html: "" };
  const heading = t("trip.arrivalHeading");
  const lines = [
    point.label,
    point.address,
    point.landmark ? t("notifications.meetingPoint.landmark", { landmark: point.landmark }) : null,
    point.parking ? t("notifications.meetingPoint.parking", { parking: point.parking }) : null,
  ].filter((line): line is string => Boolean(line));
  const mapUrl = point.mapQuery ? openMapsUrl(point.mapQuery) : null;
  const openMap = t("trip.openArrivalMap");
  return {
    text: `\n\n${heading}\n${lines.join("\n")}${mapUrl ? `\n${openMap}: ${mapUrl}` : ""}`,
    html: emailPanel(
      escapeHtml(heading),
      `<p style="margin: 8px 0 0;">${lines.map(escapeHtml).join("<br>")}</p>${
        mapUrl
          ? `<p style="margin: 8px 0 0;"><a href="${escapeHtml(mapUrl)}" target="_blank">${escapeHtml(openMap)}</a></p>`
          : ""
      }`,
    ),
  };
}

/** The confirmation's money line, in the words the booking form used. */
function confirmationMoneyLine(
  t: DiverTranslator,
  money: ConfirmationMoney,
  input: { locale: DiverLocale; startsAt: Date; timezone: string; courseSession?: boolean },
): string {
  const amount = (cents: number) => formatMoneyCents(cents, money.currency, input.locale);
  // A lead holding several seats hears the party's figure, the one the form
  // showed above the button (fourth UX review, item 5).
  const party = (money.seats ?? 1) > 1;
  const seats = money.seats ?? 1;
  if (money.due === "deposit") {
    const depositKey = input.courseSession
      ? party
        ? "notifications.bookingConfirmation.course.moneyPartyDeposit"
        : "notifications.bookingConfirmation.course.moneyDeposit"
      : party
        ? "notifications.bookingConfirmation.moneyPartyDeposit"
        : "notifications.bookingConfirmation.moneyDeposit";
    return t(depositKey, {
      seats,
      deposit: amount(money.depositCents),
      balance: amount(money.balanceCents),
      date: formatShortDate(input.startsAt, input.locale, input.timezone),
    });
  }
  if (party) {
    const partyLine = t(
      money.due === "online"
        ? "notifications.bookingConfirmation.moneyPartyOnline"
        : "notifications.bookingConfirmation.moneyPartyAtShop",
      { seats, amount: amount(money.amountCents) },
    );
    return withDeskPayment(t, partyLine, money);
  }
  const line = t(
    money.due === "online"
      ? "notifications.bookingConfirmation.moneyOnline"
      : "notifications.bookingConfirmation.moneyAtShop",
    { amount: amount(money.amountCents) },
  );
  return withDeskPayment(t, line, money);
}

/**
 * "Your seat: $95.00, due at the shop. Pay by card or cash when you arrive."
 * (fifth-loop ideas, item 21): how the desk takes money, after a figure owed
 * there, when the shop has said.
 */
function withDeskPayment(t: DiverTranslator, line: string, money: ConfirmationMoney): string {
  const desk = money.due === "at_shop" ? deskPaymentSentence(t, money.deskPayment) : null;
  return desk ? `${line} ${desk}` : line;
}

/**
 * A course's learning materials under one heading (ADR
 * 20261008-course-learning-materials): each name, its link when there is one,
 * and its note. The link is checked again here rather than trusted from the
 * caller, because this is the line that turns it into an `href` in somebody's
 * inbox — anything not `https:` is printed as its name alone. Empty strings
 * when there is nothing to list.
 */
function materialsSection(
  t: DiverTranslator,
  materials: CourseLearningMaterial[] | undefined,
  elearningCode?: string,
) {
  const items = (materials ?? []).filter((material) => material.name.trim());
  if (items.length === 0 && !elearningCode) return { text: "", html: "" };
  const heading = t("notifications.courseMaterials.heading");
  const codeLine = elearningCode
    ? t("notifications.courseMaterials.code", { code: elearningCode })
    : null;
  const textLines = items.map((material) => {
    const link = material.url && isLearningMaterialLink(material.url) ? material.url : null;
    return [
      `- ${material.name}`,
      material.note ? ` (${material.note})` : "",
      link ? `\n  ${link}` : "",
    ].join("");
  });
  const htmlItems = items.map((material) => {
    const link = material.url && isLearningMaterialLink(material.url) ? material.url : null;
    const name = link
      ? `<a href="${escapeHtml(link)}" target="_blank">${escapeHtml(material.name)}</a>`
      : escapeHtml(material.name);
    const note = material.note
      ? `<br><span style="font-size: 13px;">${escapeHtml(material.note)}</span>`
      : "";
    return `<li style="margin-bottom: 6px;">${name}${note}</li>`;
  });
  const codeHtml = codeLine
    ? `<p style="margin: 8px 0 0;"><strong>${escapeHtml(codeLine)}</strong></p>`
    : "";
  return {
    text: `\n\n${heading}\n${codeLine ? `${codeLine}\n` : ""}${textLines.join("\n")}\n`,
    html: emailPanel(
      escapeHtml(heading),
      `${codeHtml}<ul style="margin-top: 8px; padding-left: 20px; margin-bottom: 0;">${htmlItems.join("")}</ul>`,
    ),
  };
}

/** When a departure meets: its date and its hours in the shop's zone. */
export function whenLines(input: {
  locale: DiverLocale;
  timezone: string;
  startsAt: Date;
  endsAt: Date;
}) {
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const time = formatTimeRangeTz(input.startsAt, input.endsAt, input.locale, input.timezone);
  return {
    text: `${date}\n${time}`,
    html: `<p><strong>${escapeHtml(date)}</strong><br>${escapeHtml(time)}</p>`,
  };
}

/**
 * **The waiver, as the confirmation's first step** (UX review 2026-10-11, item
 * 7). One booking is one email: the Sign step sits right under the date, with
 * its own button. It is the readiness link's own page (issue #2743), so it
 * lasts as long as that link does and states no expiry of its own. Empty
 * strings when no waiver is owed, so a diver whose signature still covers the
 * trip reads nothing about one.
 */
function waiverStep(
  t: DiverTranslator,
  input: Pick<BookingConfirmationEmailInput, "waiverUrl" | "shopName" | "courseSession">,
) {
  if (!input.waiverUrl) return { text: "", html: "" };
  const key = input.courseSession
    ? "notifications.bookingConfirmation.course.waiverStep"
    : "notifications.bookingConfirmation.waiverStep";
  const lead = t(key, { shopName: input.shopName });
  const leadHtml = t(key, { shopName: escapeHtml(input.shopName) });
  const label = t("notifications.bookingConfirmation.waiverLink");
  return {
    text: `\n\n${lead}\n${label}:\n${input.waiverUrl}`,
    html: `<p><strong>${leadHtml}</strong></p>${emailButton(input.waiverUrl, label)}`,
  };
}

export function bookingConfirmationEmail(input: BookingConfirmationEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const time = formatTimeRangeTz(input.startsAt, input.endsAt, input.locale, input.timezone);
  const title = escapeHtml(input.tripTitle);
  const shop = escapeHtml(input.shopName);
  const seeWhatsLeft = t(
    input.courseSession
      ? "notifications.bookingConfirmation.course.seeWhatsLeft"
      : "notifications.common.seeWhatsLeft",
  );
  const readyText = input.readinessUrl ? `\n\n${seeWhatsLeft}:\n${input.readinessUrl}\n` : "\n";
  const readyHtml = input.readinessUrl ? emailButton(input.readinessUrl, seeWhatsLeft) : "";

  const dock = dockCallPhrase(t, input.dockCallMinutes);
  const packingItems = [
    ...(input.packingList ?? []).map((item) => item.trim()).filter(Boolean),
    ...(input.packingLogbook ? [t("trip.packLogbook")] : []),
  ];
  const packingHeading = t("notifications.bookingConfirmation.packingHeading");
  const reminderText = packingItems.length
    ? `\n\n${packingHeading}\n${packingItems.map((item) => `- ${item}`).join("\n")}\n`
    : "";
  const reminderHtml = packingItems.length
    ? emailPanel(
        escapeHtml(packingHeading),
        `<ul style="margin-top: 8px; padding-left: 20px; margin-bottom: 0;">${packingItems.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`,
      )
    : "";

  const confirmed = t("notifications.bookingConfirmation.confirmed", {
    tripTitle: input.tripTitle,
  });
  const confirmedHtml = t("notifications.bookingConfirmation.confirmed", {
    tripTitle: `<strong>${title}</strong>`,
  });
  const dockNote = input.courseSession
    ? t("notifications.bookingConfirmation.course.arriveNote", {
        minutes: input.dockCallMinutes ?? 30,
      })
    : t("notifications.bookingConfirmation.dockNote", { dock, shopName: input.shopName });
  const dockNoteHtml = input.courseSession
    ? dockNote
    : t("notifications.bookingConfirmation.dockNote", { dock, shopName: shop });
  // A course's learning materials, above the packing list: the eLearning is
  // the one thing on this page with a deadline weeks before the boat.
  const materials = materialsSection(t, input.learningMaterials, input.elearningCode);
  const waiver = waiverStep(t, input);
  const where = meetingPointSection(t, input.meetingPoint);
  // The terms the diver agreed to, under the time (ux review 2026-10-11, item
  // 5): what they pay and where, and until when they can walk away for free.
  const terms = [
    input.money ? confirmationMoneyLine(t, input.money, input) : null,
    input.partyPaid
      ? t("notifications.bookingConfirmation.partyPaid", {
          seats: input.partyPaid.seats,
          amount: formatMoneyCents(
            input.partyPaid.amountCents,
            input.partyPaid.currency,
            input.locale,
          ),
        })
      : null,
    input.freeCancellationUntil
      ? t("trip.freeCancellationUntil", {
          when: formatDateTimeTz(input.freeCancellationUntil, input.locale, input.timezone),
        })
      : null,
  ].filter((line): line is string => Boolean(line));
  const termsText = terms.length ? `\n\n${terms.join("\n")}` : "";
  const termsHtml = terms.length ? `<p>${terms.map(escapeHtml).join("<br>")}</p>` : "";
  const addToCalendar = t("trip.addToCalendar");
  const calendarText = input.calendarUrl ? `\n${addToCalendar}:\n${input.calendarUrl}` : "";
  const calendarHtml = input.calendarUrl
    ? `<p><a href="${escapeHtml(input.calendarUrl)}">${escapeHtml(addToCalendar)}</a></p>`
    : "";

  return {
    subject: t(
      input.courseSession
        ? "notifications.bookingConfirmation.course.subject"
        : "notifications.bookingConfirmation.subject",
      { tripTitle: input.tripTitle },
    ),
    text: `${greeting.text}\n\n${confirmed}\n\n${date}\n${time}${termsText}${waiver.text}\n\n${dockNote}${where.text}${readyText}${calendarText}${materials.text}${reminderText}`,
    html: `<p>${greeting.html}</p><p>${confirmedHtml}</p><p><strong>${escapeHtml(date)}</strong><br>${escapeHtml(time)}</p>${termsHtml}${waiver.html}<p>${dockNoteHtml}</p>${where.html}${readyHtml}${calendarHtml}${materials.html}${reminderHtml}`,
  };
}

type BookingHandoffEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  bookingUrl: string;
  expiresAt: Date;
  timezone: string;
};

/**
 * **One link that brings a diver's details across** (ADR
 * 20260906-before-you-ask, decision 3; H-20260906-diveday-fill-already-knows b). Sent to an address typed cold
 * into a booking form that matches a diver the shop already knows. Worded as
 * the shortcut it is, and nothing more: the page it opens says what is on
 * file, so this says only which departure, and for how long the link stands.
 */
export function bookingHandoffEmail(input: BookingHandoffEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const body = t("notifications.bookingHandoff.body", {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
  });
  const bodyHtml = t("notifications.bookingHandoff.body", {
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
  });
  const openLink = t("notifications.bookingHandoff.openLink");

  return {
    subject: t("notifications.bookingHandoff.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n\n${input.bookingUrl}\n\n${t(
      "notifications.bookingHandoff.expiry",
      { expiresAt },
    )}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${emailButton(
      input.bookingUrl,
      openLink,
    )}<p>${t("notifications.bookingHandoff.expiry", { expiresAt: escapeHtml(expiresAt) })}</p>`,
  };
}
