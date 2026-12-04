import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { escapeHtml } from "@/lib/platform/html";
import { type CalendarDate, formatCalendarDate } from "@/lib/time/calendar-date";
import {
  formatDateTimeTz,
  formatMoneyScanned,
  formatShortDate,
  formatTimeRangeTz,
} from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import {
  COURSE_INQUIRY_EXPERIENCE_KEYS,
  type CourseInquiryExperience,
} from "@/lib/training/course-inquiry";
import { emailButton, type NotificationEmail } from "./email";
import { notificationGreeting } from "./greeting";

// i18n-exempt-file: the terminal renderer for outbound email — no downstream
// React component picks words for a sent message, so this file resolves its
// own text via diverTranslator against the recipient shop's locale rather
// than returning a code (docs ADR 20260731-notification-locale). Every
// dynamic value (names, titles, free text) is still escaped for the html
// body exactly as before; only the surrounding words are now translated.

type WaitlistInviteEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  /** The public trip page where the freed seat can be claimed. */
  bookingUrl: string;
  /**
   * Self-serve opt-out of courtesy email. Present on the commercial offer
   * (`seat_offer_commercial`) only: an invite to a diver who asked for this
   * departure is service mail and carries none (H-20261005-one-interest-table-names, D-2 option b).
   */
  unsubscribeUrl?: string;
  /** How many seats the waiting party asked for (fourth review, item 34); one when absent. */
  partySize?: number;
  /** A course session: the words say first day and started, not boat and sailed. */
  courseSession?: boolean;
  /**
   * The run's date the diver waited for, when the nightly roll moved them to
   * this one (fourth review, item 31): the invite then says that date filled
   * and this one has room, rather than offering a date they never asked for.
   */
  sailedStartsAt?: Date;
};

type TripInvitationEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  bookingUrl: string;
  /** Present on the commercial offer only (`seat_offer_commercial`). */
  unsubscribeUrl?: string;
  /** A course session's prerequisite note, in the shop's words. */
  prerequisiteNote?: string;
};

type LastMinuteDealEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  /** Percent off; absent for a fixed-amount deal. */
  discountPercent?: number;
  /** A fixed amount off the whole booking, in minor units, with its currency. */
  discountAmountCents?: number;
  currency?: string;
  /** The code the diver types on the booking form. */
  code: string;
  bookingUrl: string;
  /** When the code stops working — pinned to the trip's own departure. */
  expiresAt: Date;
  /** This recipient's own self-serve unsubscribe link (Leo — self-serve email unsubscribe). */
  unsubscribeUrl: string;
};

type CheckoutRecoveryEmailInput = {
  locale: DiverLocale;
  shopName: string;
  tripTitle: string;
  startsAt: Date;
  endsAt: Date;
  timezone: string;
  /** Stripe's hosted checkout page for this exact session — resumes, doesn't restart. */
  checkoutUrl: string;
  /**
   * This recipient's own self-serve opt-out. Required, not optional: nobody
   * receiving this has a confirmed booking behind them, which is what makes it
   * a commercial send rather than service messaging
   * (ADR 20260814-checkout-recovery-is-commercial).
   */
  unsubscribeUrl: string;
};

export function waitlistInviteEmail(input: WaitlistInviteEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const time = formatTimeRangeTz(input.startsAt, input.endsAt, input.locale, input.timezone);
  const title = escapeHtml(input.tripTitle);
  const seats = Math.max(1, input.partySize ?? 1);

  // A rolled interest hears why the date moved; a party hears its count; anyone
  // else, that a seat opened.
  const bodyFor = (tripTitle: string) =>
    input.sailedStartsAt
      ? t(
          input.courseSession
            ? "notifications.waitlistInvite.course.rolledBody"
            : "notifications.waitlistInvite.rolledBody",
          {
            sailed: formatShortDate(input.sailedStartsAt, input.locale, input.timezone),
            date,
            seats,
            tripTitle,
          },
        )
      : seats > 1
        ? t("notifications.waitlistInvite.bodyParty", { seats, tripTitle })
        : t("notifications.waitlistInvite.body", { tripTitle, shopName: input.shopName });
  const body = bodyFor(input.tripTitle);
  const bodyHtml = bodyFor(`<strong>${title}</strong>`);
  const claim = t("notifications.waitlistInvite.claim");
  const footer = t(
    input.courseSession
      ? "notifications.waitlistInvite.course.footer"
      : "notifications.waitlistInvite.footer",
  );
  // The way out is drawn only when the schema gave one (`seat_offer_commercial`).
  const unsubscribe = t("notifications.common.courtesyUnsubscribe", { shopName: input.shopName });
  const unsubscribeText = input.unsubscribeUrl
    ? `\n\n${unsubscribe}:\n${input.unsubscribeUrl}`
    : "";
  const unsubscribeHtml = input.unsubscribeUrl
    ? `<p><a href="${escapeHtml(input.unsubscribeUrl)}">${escapeHtml(unsubscribe)}</a></p>`
    : "";

  return {
    subject:
      seats > 1
        ? t("notifications.waitlistInvite.subjectParty", { seats, tripTitle: input.tripTitle })
        : t("notifications.waitlistInvite.subject", { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n\n${date}\n${time}\n\n${claim}:\n${input.bookingUrl}\n\n${footer}${unsubscribeText}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p><p><strong>${escapeHtml(date)}</strong><br>${escapeHtml(time)}</p>${emailButton(input.bookingUrl, t("notifications.waitlistInvite.claimLink"))}<p>${footer}</p>${unsubscribeHtml}`,
  };
}

export function tripInvitationEmail(input: TripInvitationEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const time = formatTimeRangeTz(input.startsAt, input.endsAt, input.locale, input.timezone);
  const title = escapeHtml(input.tripTitle);
  const body = t("notifications.tripInvitation.body", {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
  });
  const bodyHtml = t("notifications.tripInvitation.body", {
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${title}</strong>`,
  });
  const note = t("notifications.tripInvitation.note");
  const link = t("notifications.tripInvitation.link");
  const prerequisite = input.prerequisiteNote
    ? t("notifications.tripInvitation.prerequisite", { note: input.prerequisiteNote })
    : null;
  const prerequisiteHtml = input.prerequisiteNote
    ? `<p>${t("notifications.tripInvitation.prerequisite", { note: escapeHtml(input.prerequisiteNote) })}</p>`
    : "";
  // Only the commercial offer carries a way out (`seat_offer_commercial`,
  // issue #1953): the reply to a diver's own date request is service mail.
  // The schema decides which, by requiring the field on one kind and not
  // having it on the other; this only draws what it was given.
  const unsubscribe = input.unsubscribeUrl
    ? t("notifications.common.courtesyUnsubscribe", { shopName: input.shopName })
    : null;
  const unsubscribeText = input.unsubscribeUrl
    ? `\n\n${unsubscribe}:\n${input.unsubscribeUrl}\n`
    : "";
  const unsubscribeHtml =
    input.unsubscribeUrl && unsubscribe
      ? `<p><a href="${escapeHtml(input.unsubscribeUrl)}">${escapeHtml(unsubscribe)}</a></p>`
      : "";
  return {
    subject: t("notifications.tripInvitation.subject", {
      shopName: input.shopName,
      tripTitle: input.tripTitle,
    }),
    text: `${[greeting.text, body, `${date} · ${time}`, ...(prerequisite ? [prerequisite] : []), note, `${link}:`, input.bookingUrl].join("\n\n")}${unsubscribeText}`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p><p><strong>${date}</strong><br>${time}</p>${prerequisiteHtml}<p>${note}</p>${emailButton(input.bookingUrl, link)}${unsubscribeHtml}`,
  };
}

/**
 * A staff-sent last-minute-fill discount (docs ADR 20260727-last-minute-fill-promos).
 * Leads with the deal, not the shop's inventory problem — a diver doesn't
 * need to know the trip is under capacity to want a good price on a dive.
 */
export function lastMinuteDealEmail(input: LastMinuteDealEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const time = formatTimeRangeTz(input.startsAt, input.endsAt, input.locale, input.timezone);
  const expires = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const title = escapeHtml(input.tripTitle);
  const code = escapeHtml(input.code);

  // "25%" or "$20": the one figure the deal is about, said the same way in
  // the subject, the text and the HTML.
  const discount =
    input.discountAmountCents !== undefined
      ? formatMoneyScanned(input.discountAmountCents, input.currency ?? "usd", input.locale)
      : `${input.discountPercent ?? 0}%`;
  const body = t("notifications.lastMinuteDeal.body", {
    shopName: input.shopName,
    discount,
    tripTitle: input.tripTitle,
  });
  const bodyHtml = t("notifications.lastMinuteDeal.body", {
    shopName: escapeHtml(input.shopName),
    discount: `<strong>${escapeHtml(discount)}</strong>`,
    tripTitle: `<strong>${title}</strong>`,
  });
  const useCode = t("notifications.lastMinuteDeal.useCode", { code: input.code });
  const useCodeHtml = t("notifications.lastMinuteDeal.useCode", {
    code: `<strong>${code}</strong>`,
  });
  const expiry = t("notifications.lastMinuteDeal.expiry", { expires });
  const unsubscribe = t("notifications.lastMinuteDeal.unsubscribe", { shopName: input.shopName });
  const unsubscribeUrl = escapeHtml(input.unsubscribeUrl);

  return {
    subject: t("notifications.lastMinuteDeal.subject", {
      discount,
      tripTitle: input.tripTitle,
    }),
    text: `${greeting.text}\n\n${body}\n\n${date}\n${time}\n\n${useCode}\n${input.bookingUrl}\n\n${expiry}\n\n${unsubscribe}:\n${input.unsubscribeUrl}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p><p><strong>${escapeHtml(date)}</strong><br>${escapeHtml(time)}</p><p>${useCodeHtml}</p>${emailButton(input.bookingUrl, t("notifications.lastMinuteDeal.bookLink", { tripTitle: title }))}<p>${t("notifications.lastMinuteDeal.expiry", { expires: escapeHtml(expires) })}</p><p><a href="${unsubscribeUrl}">${escapeHtml(unsubscribe)}</a></p>`,
  };
}

/**
 * The seat is held regardless of payment (docs ADR 20260721-checkout-at-booking)
 * — this is a nudge to finish paying, not a "you're about to lose your spot"
 * threat, since that would be false.
 */
export function checkoutRecoveryEmail(input: CheckoutRecoveryEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const date = formatShortDate(input.startsAt, input.locale, input.timezone);
  const time = formatTimeRangeTz(input.startsAt, input.endsAt, input.locale, input.timezone);
  const title = escapeHtml(input.tripTitle);

  const body = t("notifications.checkoutRecovery.body", {
    tripTitle: input.tripTitle,
    shopName: input.shopName,
  });
  const bodyHtml = t("notifications.checkoutRecovery.body", {
    tripTitle: `<strong>${title}</strong>`,
    shopName: escapeHtml(input.shopName),
  });
  const pickUp = t("notifications.checkoutRecovery.pickUp");
  // The same words and the same opt-out flag the wait-list invite carries —
  // one courtesy-email switch, so a diver who turns it off turns off all of it.
  const unsubscribe = t("notifications.common.courtesyUnsubscribe", { shopName: input.shopName });
  const unsubscribeUrl = escapeHtml(input.unsubscribeUrl);

  return {
    subject: t("notifications.checkoutRecovery.subject", { tripTitle: input.tripTitle }),
    text: `${t("notifications.common.greetingGeneric")}\n\n${body}\n\n${date}\n${time}\n\n${pickUp}:\n${input.checkoutUrl}\n\n${unsubscribe}:\n${input.unsubscribeUrl}\n`,
    html: `<p>${t("notifications.common.greetingGeneric")}</p><p>${bodyHtml}</p><p><strong>${escapeHtml(date)}</strong><br>${escapeHtml(time)}</p>${emailButton(input.checkoutUrl, t("notifications.checkoutRecovery.finishPaying"))}<p><a href="${unsubscribeUrl}">${escapeHtml(unsubscribe)}</a></p>`,
  };
}

type CourseInquiryEmailInput = {
  locale: DiverLocale;
  shopName: string;
  courseTitle: string;
  /** Every field the diver could have left blank — the shop's own inbox
   *  shows "Not said" rather than an empty line (mirrors src/lib/training/course-inquiry.ts). */
  inquirerName?: string;
  inquirerEmail?: string;
  inquirerPhone?: string;
  experience?: CourseInquiryExperience;
  timing?: string;
  /**
   * The dates the diver named, if they named any. Unlike every other blank
   * above these render *nothing* rather than "Not said" — `timing`'s free text
   * already answers "when", so a "Dates asked for: Not said" line would be a
   * second empty answer to a question that was not asked twice.
   */
  preferredDate?: CalendarDate;
  alternateDate?: CalendarDate;
  dateFlexible?: boolean;
  divers?: number;
  message?: string;
};

/**
 * Lands in the shop's own contact inbox, not a diver's — the notification
 * counterpart to the `mailto:` composer a diver can still use directly
 * (CourseInquiry.tsx). Uses the shop's locale like every other shop-facing
 * send (staffInviteEmail), not English-only like the founder-only
 * the new_account operator alert.
 */
export function interestReceivedEmail(input: CourseInquiryEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const notSaid = t("inquiry.notSaid");
  const name = input.inquirerName?.trim() || t("notifications.courseInquiry.anonymous");
  const email = input.inquirerEmail?.trim() || notSaid;
  const phone = input.inquirerPhone?.trim() || notSaid;
  const timing = input.timing?.trim() || notSaid;
  const divers = input.divers != null ? String(input.divers) : notSaid;
  const experience = input.experience
    ? t(COURSE_INQUIRY_EXPERIENCE_KEYS[input.experience])
    : notSaid;
  const message = input.message?.trim() || "";

  const courseTitle = escapeHtml(input.courseTitle);
  const intro = t("notifications.courseInquiry.intro", { name, courseTitle: input.courseTitle });
  const introHtml = t("notifications.courseInquiry.intro", {
    name: escapeHtml(name),
    courseTitle: `<strong>${courseTitle}</strong>`,
  });
  const contact = t("notifications.courseInquiry.contact", { email, phone });
  const contactHtml = t("notifications.courseInquiry.contact", {
    email: escapeHtml(email),
    phone: escapeHtml(phone),
  });
  const timingLine = t("notifications.courseInquiry.timing", { timing });
  const diversLine = t("notifications.courseInquiry.divers", { divers });
  const experienceLine = t("notifications.courseInquiry.experience", { experience });
  // Above the free-text "when suits": the structured answer leads, the diver's
  // own words qualify it. A disjunction list ("Aug 6 or Aug 13") rather than a
  // hand-joined string, so the separator is the locale's and not English's.
  const named = [input.preferredDate, input.alternateDate].filter((d) => d != null);
  const datesLine =
    named.length > 0
      ? t(
          input.dateFlexible
            ? "notifications.courseInquiry.datesFlexible"
            : "notifications.courseInquiry.dates",
          {
            dates: cachedListFormat(input.locale, { style: "long", type: "disjunction" }).format(
              named.map((date) => formatCalendarDate(date, input.locale)),
            ),
          },
        )
      : null;
  const facts = [datesLine, timingLine, diversLine, experienceLine].filter((line) => line != null);

  return {
    subject: t("notifications.courseInquiry.subject", { courseTitle: input.courseTitle }),
    text: `${intro}\n\n${contact}\n${facts.join("\n")}${message ? `\n\n${message}` : ""}\n`,
    html: `<p>${introHtml}</p><p>${contactHtml}<br>${facts.map(escapeHtml).join("<br>")}</p>${message ? `<p>${escapeHtml(message)}</p>` : ""}`,
  };
}
