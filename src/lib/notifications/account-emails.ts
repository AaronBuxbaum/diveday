import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { escapeHtml } from "@/lib/platform/html";
import { formatDateTimeTz } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { emailButton, type NotificationEmail } from "./email";
import { notificationGreeting } from "./greeting";

// i18n-exempt-file: the terminal renderer for outbound email — no downstream
// React component picks words for a sent message, so this file resolves its
// own text via diverTranslator against the recipient shop's locale rather
// than returning a code (docs ADR 20260731-notification-locale). Every
// dynamic value (names, titles, free text) is still escaped for the html
// body exactly as before; only the surrounding words are now translated.

type WelcomeEmailInput = {
  locale: DiverLocale;
  ownerName: string;
  shopName: string;
  signInUrl: string;
};

/**
 * Sent once, right after `/onboard` creates the shop — no action link beyond
 * a sign-in nudge, since onboarding already signs the owner in immediately.
 */
export function welcomeEmail(input: WelcomeEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.ownerName);
  const shop = escapeHtml(input.shopName);

  const body = t("notifications.welcome.body", { shopName: input.shopName });
  const bodyHtml = t("notifications.welcome.body", { shopName: `<strong>${shop}</strong>` });
  const signIn = t("notifications.welcome.signIn");
  const footer = t("notifications.welcome.footer");

  return {
    subject: t("notifications.welcome.subject", { shopName: input.shopName }),
    text: `${greeting.text}\n\n${body}\n\n${signIn}:\n${input.signInUrl}\n\n${footer}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${emailButton(input.signInUrl, signIn)}<p>${footer}</p>`,
  };
}

type VerifyAccountEmailInput = {
  locale: DiverLocale;
  ownerName: string;
  verifyUrl: string;
  expiresAt: Date;
  timezone: string;
};

export function verifyAccountEmail(input: VerifyAccountEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.ownerName);
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const confirm = t("notifications.verifyAccount.confirm");
  const expiry = t("notifications.verifyAccount.expiry", { expiresAt });

  return {
    subject: t("notifications.verifyAccount.subject"),
    text: `${greeting.text}\n\n${confirm}:\n${input.verifyUrl}\n\n${expiry}\n`,
    html: `<p>${greeting.html}</p>${emailButton(input.verifyUrl, confirm)}<p>${t("notifications.verifyAccount.expiry", { expiresAt: escapeHtml(expiresAt) })}</p>`,
  };
}

export type ContactEmailConfirmationEmailInput = {
  locale: DiverLocale;
  shopName: string;
  confirmUrl: string;
  expiresAt: Date;
  timezone: string;
};

/**
 * To the shop's own front desk: one line saying what confirming does (replies
 * from divers land here), one button, the expiry. No greeting by name -- the
 * recipient is a mailbox the whole team reads, not a person (issue #1288).
 */
export function contactEmailConfirmationEmail(
  input: ContactEmailConfirmationEmailInput,
): NotificationEmail {
  const t = diverTranslator(input.locale);
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const body = t("notifications.contactEmailConfirmation.body", { shopName: input.shopName });
  const bodyHtml = t("notifications.contactEmailConfirmation.body", {
    shopName: escapeHtml(input.shopName),
  });
  const confirm = t("notifications.contactEmailConfirmation.confirm");
  const expiry = t("notifications.contactEmailConfirmation.expiry", {
    expiresAt,
    shopName: input.shopName,
  });

  return {
    subject: t("notifications.contactEmailConfirmation.subject", { shopName: input.shopName }),
    text: `${body}\n\n${confirm}:\n${input.confirmUrl}\n\n${expiry}\n`,
    html: `<p>${bodyHtml}</p>${emailButton(input.confirmUrl, confirm)}<p>${t("notifications.contactEmailConfirmation.expiry", { expiresAt: escapeHtml(expiresAt), shopName: escapeHtml(input.shopName) })}</p>`,
  };
}

type StaffInviteEmailInput = {
  locale: DiverLocale;
  inviteeName: string;
  shopName: string;
  inviterName: string;
  roleLabels: string[];
  inviteUrl: string;
  expiresAt: Date;
  timezone: string;
};

export function staffInviteEmail(input: StaffInviteEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.inviteeName);
  const roles = cachedListFormat(input.locale, { style: "long", type: "conjunction" }).format(
    input.roleLabels,
  );
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const shop = escapeHtml(input.shopName);

  const body = t("notifications.staffInvite.body", {
    inviterName: input.inviterName,
    shopName: input.shopName,
    roles,
  });
  const bodyHtml = t("notifications.staffInvite.body", {
    inviterName: escapeHtml(input.inviterName),
    shopName: `<strong>${shop}</strong>`,
    roles: escapeHtml(roles),
  });
  const setPassword = t("notifications.staffInvite.setPassword");
  const expiry = t("notifications.staffInvite.expiry", { expiresAt });

  return {
    subject: t("notifications.staffInvite.subject", {
      inviterName: input.inviterName,
      shopName: input.shopName,
    }),
    text: `${greeting.text}\n\n${body}\n\n${setPassword}:\n${input.inviteUrl}\n\n${expiry}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${emailButton(input.inviteUrl, setPassword)}<p>${t("notifications.staffInvite.expiry", { expiresAt: escapeHtml(expiresAt) })}</p>`,
  };
}

type MagicSignInEmailInput = {
  locale: DiverLocale;
  ownerName: string;
  signInUrl: string;
  expiresAt: Date;
  timezone: string;
};

export function magicSignInEmail(input: MagicSignInEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.ownerName);
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const body = t("notifications.magicSignIn.body");
  const choose = t("notifications.magicSignIn.choose");
  const expiry = t("notifications.magicSignIn.expiry", { expiresAt });

  return {
    subject: t("notifications.magicSignIn.subject"),
    text: `${greeting.text}\n\n${body} ${choose}:\n${input.signInUrl}\n\n${expiry}\n`,
    html: `<p>${greeting.html}</p><p>${body}</p>${emailButton(input.signInUrl, choose)}<p>${t("notifications.magicSignIn.expiry", { expiresAt: escapeHtml(expiresAt) })}</p>`,
  };
}

type DiverSignInEmailInput = {
  locale: DiverLocale;
  diverName: string;
  shopName: string;
  signInUrl: string;
  expiresAt: Date;
  timezone: string;
};

/** A diver's one-tap sign-in to one shop's pages (ADR 20261125-diver-sign-in). */
export function diverSignInEmail(input: DiverSignInEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.diverName);
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const body = t("notifications.diverSignIn.body", { shopName: input.shopName });
  const bodyHtml = t("notifications.diverSignIn.body", {
    shopName: `<strong>${escapeHtml(input.shopName)}</strong>`,
  });
  const choose = t("notifications.diverSignIn.choose");
  const expiry = t("notifications.diverSignIn.expiry", { expiresAt });

  return {
    subject: t("notifications.diverSignIn.subject", { shopName: input.shopName }),
    text: `${greeting.text}\n\n${body}\n\n${choose}:\n${input.signInUrl}\n\n${expiry}\n`,
    html: `<p>${greeting.html}</p><p>${bodyHtml}</p>${emailButton(input.signInUrl, choose)}<p>${t("notifications.diverSignIn.expiry", { expiresAt: escapeHtml(expiresAt) })}</p>`,
  };
}

type PasswordResetEmailInput = {
  locale: DiverLocale;
  ownerName: string;
  resetUrl: string;
  expiresAt: Date;
  timezone: string;
};

export function passwordResetEmail(input: PasswordResetEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.ownerName);
  const expiresAt = formatDateTimeTz(input.expiresAt, input.locale, input.timezone);
  const body = t("notifications.passwordReset.body");
  const choose = t("notifications.passwordReset.choose");
  const expiry = t("notifications.passwordReset.expiry", { expiresAt });

  return {
    subject: t("notifications.passwordReset.subject"),
    text: `${greeting.text}\n\n${body} ${choose}:\n${input.resetUrl}\n\n${expiry}\n`,
    html: `<p>${greeting.html}</p><p>${body}</p>${emailButton(input.resetUrl, choose)}<p>${t("notifications.passwordReset.expiry", { expiresAt: escapeHtml(expiresAt) })}</p>`,
  };
}

type PasswordChangedEmailInput = {
  locale: DiverLocale;
  ownerName: string;
  /**
   * The recovery link for someone this *wasn't* — omitted only when
   * APP_HOST isn't configured. Never "sign in and set a new password":
   * the whole point of this notice is that the old password no longer
   * works for whoever didn't make this change, so the only usable recovery
   * path is requesting a fresh reset (security review finding).
   */
  forgotPasswordUrl?: string;
};

export function passwordChangedEmail(input: PasswordChangedEmailInput): NotificationEmail {
  const t = diverTranslator(input.locale);
  const greeting = notificationGreeting(t, input.ownerName);
  const recoveryText = input.forgotPasswordUrl
    ? `${t("notifications.passwordChanged.recoveryWithLink")}:\n${input.forgotPasswordUrl}\n`
    : `${t("notifications.passwordChanged.recoveryNoLink")}\n`;
  const recoveryHtml = input.forgotPasswordUrl
    ? `<p>${t("notifications.passwordChanged.recoveryWithLinkHtml", { link: `<a href="${escapeHtml(input.forgotPasswordUrl)}">${t("notifications.passwordChanged.recoveryLinkText")}</a>` })}</p>`
    : `<p>${t("notifications.passwordChanged.recoveryNoLink")}</p>`;

  return {
    subject: t("notifications.passwordChanged.subject"),
    text: `${greeting.text}\n\n${t("notifications.passwordChanged.body")}\n\n${recoveryText}`,
    html: `<p>${greeting.html}</p><p>${t("notifications.passwordChanged.body")}</p>${recoveryHtml}`,
  };
}

export type StaffReplyEmailInput = {
  subject: string;
  body: string;
};

/**
 * A staffer's reply (ADR 20260907-two-way-inbox): their words, as typed, under
 * the thread's subject. No greeting, no sign-off and no copy — the shop's name
 * is the chrome's, and a sentence DiveDay added to a person's own message
 * would be the one thing in it they did not say.
 */
export function staffReplyEmail(input: StaffReplyEmailInput): NotificationEmail {
  const paragraphs = input.body
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
  return {
    subject: input.subject,
    text: `${paragraphs.join("\n\n")}\n`,
    html: paragraphs
      .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
      .join(""),
  };
}
