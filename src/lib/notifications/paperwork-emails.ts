import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { escapeHtml } from "@/lib/platform/html";
import { formatDateTimeTz } from "@/lib/time/format";
import { emailButton, type NotificationEmail } from "./email";
import { notificationGreeting } from "./greeting";

// i18n-exempt-file: the terminal renderer for outbound email — no downstream
// React component picks words for a sent message, so this file resolves its
// own text via diverTranslator against the recipient shop's locale rather
// than returning a code (docs ADR 20260731-notification-locale). Every
// dynamic value (names, titles, free text) is still escaped for the html
// body exactly as before; only the surrounding words are now translated.

type WaiverRequestEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle?: string;
  completionUrl: string;
  expiresAt: Date;
  timezone: string;
};

/**
 * **No `completionUrl`, and no other URL either** (issue #1453). The guardian's
 * copy is a record of something already signed, not a door — a second bearer
 * link to a third party is the one thing the issue refuses outright. The shape
 * carries nothing a button could be built from, so a copy-paste of
 * `waiverRequestEmail` cannot accidentally reintroduce one.
 */
type GuardianReleaseCopyEmailInput = {
  locale: DiverLocale;
  guardianName: string;
  diverName: string;
  shopName: string;
  releaseTitle: string;
  releaseVersion: number;
  signedAt: Date;
  timezone: string;
  /** See `guardianReleaseCopySchema` — it changes the closing sentence only. */
  medicalReviewPending?: boolean;
};

type ReadinessLinkEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  tripTitle: string;
  readinessUrl: string;
  expiresAt: Date;
  timezone: string;
  purpose?: "course_forms" | "other_day" | "log_entry" | "cancel_by_text";
  courseSession?: boolean;
};

export function waiverRequestEmail(input: WaiverRequestEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const tripTitle = input.tripTitle?.trim();
  const title = tripTitle ? escapeHtml(tripTitle) : null;
  const shop = escapeHtml(input.shopName);

  const body = tripTitle
    ? t("notifications.waiverRequest.body", {
        shopName: input.shopName,
        tripTitle,
      })
    : t("notifications.waiverRequest.genericBody", { shopName: input.shopName });
  const bodyHtml = tripTitle
    ? t("notifications.waiverRequest.body", {
        shopName: shop,
        tripTitle: `<strong>${title}</strong>`,
      })
    : t("notifications.waiverRequest.genericBody", { shopName: shop });
  const completeText = t("notifications.waiverRequest.completeText");
  const completeLink = t("notifications.waiverRequest.completeLink");
  const expiry = t("notifications.waiverRequest.expiry", { expiresAt });
  const subject = tripTitle
    ? t("notifications.waiverRequest.subject", { tripTitle })
    : t("notifications.waiverRequest.genericSubject");

  return {
    subject,
    text: `${greeting.text}\n\n${body} ${completeText}:\n${input.completionUrl}\n\n${expiry}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${emailButton(input.completionUrl, completeLink)}<p>${t("notifications.waiverRequest.expiry", { expiresAt: escapeHtml(expiresAt) })}</p>`,
  };
}

/**
 * **What a parent gets for putting their name to their child's release**
 * (issue #1453, owner decision 2026-09-10).
 *
 * Four facts and a full stop: the shop, the diver, which release and version,
 * and the day it was signed. **No medical answers** — the questionnaire is the
 * diver's health information and a courtesy copy is not where it goes — and
 * **no link, no token, no button**, because the release is already signed and
 * a second capability URL to a third party is a security surface with nothing
 * behind it. `email.test.ts` asserts the rendered body contains no anchor and
 * no `http`, in both locales, so this stays true through the next edit.
 */
export function guardianReleaseCopyEmail(input: GuardianReleaseCopyEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.guardianName);
  const signedAt = formatDateTimeTz(input.signedAt, input.locale, input.timezone);
  const values = {
    shopName: input.shopName,
    diverName: input.diverName,
    releaseTitle: input.releaseTitle,
    releaseVersion: input.releaseVersion,
    signedAt,
  };
  const body = t("notifications.guardianReleaseCopy.body", values);
  const bodyHtml = t("notifications.guardianReleaseCopy.body", {
    shopName: escapeHtml(input.shopName),
    diverName: escapeHtml(input.diverName),
    releaseTitle: escapeHtml(input.releaseTitle),
    releaseVersion: input.releaseVersion,
    signedAt: escapeHtml(signedAt),
  });
  const note = input.medicalReviewPending
    ? t("notifications.guardianReleaseCopy.noteMedicalReview", {
        shopName: input.shopName,
        diverName: input.diverName,
      })
    : t("notifications.guardianReleaseCopy.note");
  const noteHtml = input.medicalReviewPending
    ? t("notifications.guardianReleaseCopy.noteMedicalReview", {
        shopName: escapeHtml(input.shopName),
        diverName: escapeHtml(input.diverName),
      })
    : note;

  return {
    subject: t("notifications.guardianReleaseCopy.subject", { diverName: input.diverName }),
    text: `${greeting.text}\n\n${body}\n\n${note}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p><p>${noteHtml}</p>`,
  };
}

/**
 * **The diver's replacement trip-prep link**, asked for from the dead page
 * their old one now shows (issue #850).
 *
 * Short on purpose: this email exists to carry a link somebody has just asked
 * for and is waiting on, so it says which departure it is about, why it
 * arrived, and when it dies. The "what's left before you sail" content is the
 * page's job, one tap away — restating it here would be a second surface to
 * keep in step with readiness and it would go stale in the diver's inbox.
 */
const READINESS_LINK_WORDS = {
  rescue: {
    subject: "notifications.readinessLink.subject",
    body: "notifications.readinessLink.body",
    openLink: "notifications.readinessLink.openLink",
  },
  course_forms: {
    subject: "notifications.courseFormsLink.subject",
    body: "notifications.courseFormsLink.body",
    openLink: "notifications.courseFormsLink.openLink",
  },
  other_day: {
    subject: "notifications.otherDayLink.subject",
    body: "notifications.otherDayLink.body",
    openLink: "notifications.otherDayLink.openLink",
  },
  log_entry: {
    subject: "notifications.logEntryLink.subject",
    body: "notifications.logEntryLink.body",
    openLink: "notifications.logEntryLink.openLink",
  },
  // A diver texted CANCEL, which stopped texts and not the seat (notifications-09).
  cancel_by_text: {
    subject: "notifications.cancelByTextLink.subject",
    body: "notifications.cancelByTextLink.body",
    openLink: "notifications.cancelByTextLink.openLink",
  },
} as const;

export function readinessLinkEmail(input: ReadinessLinkEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  // The course-forms send is the same link for a different reason: the release
  // is signed and the course's forms are not (ADR 20261008-course-forms), so it
  // must not tell the diver a link of theirs expired.
  // `other_day` and `log_entry` are the diver asking for another of their days
  // from one booking's page (H-20261014-other-days-send-fresh), so neither says anything expired either.
  const words = READINESS_LINK_WORDS[input.purpose ?? "rescue"];
  const bodyKey =
    input.courseSession && !input.purpose ? "notifications.readinessLink.courseBody" : words.body;
  const body = t(bodyKey, {
    shopName: input.shopName,
    tripTitle: input.tripTitle,
  });
  const bodyHtml = t(bodyKey, {
    shopName: escapeHtml(input.shopName),
    tripTitle: `<strong>${escapeHtml(input.tripTitle)}</strong>`,
  });
  const openLink = t(words.openLink);

  return {
    subject: t(words.subject, { tripTitle: input.tripTitle }),
    text: `${greeting.text}\n\n${body}\n\n${input.readinessUrl}\n\n${t(
      "notifications.readinessLink.expiry",
      { expiresAt },
    )}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${emailButton(
      input.readinessUrl,
      openLink,
    )}<p>${t("notifications.readinessLink.expiry", { expiresAt: escapeHtml(expiresAt) })}</p>`,
  };
}
