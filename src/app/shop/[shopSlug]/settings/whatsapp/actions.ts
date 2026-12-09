"use server";
import { z } from "zod";
import { canPersonManageMessagingSettings } from "@/db/accounts/authz";
import {
  disconnectShopWhatsAppAccount,
  getShopWhatsAppAccount,
  markShopWhatsAppVerified,
  type WhatsAppConnectRefusal,
  whatsAppProviderForAccount,
} from "@/db/messages/whatsapp-accounts";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import {
  completeWhatsAppSignup,
  type WhatsAppSignupOutcome,
  whatsAppSignupConfigFromEnvironment,
} from "@/features/messages/whatsapp-signup";
import { parseForm, single } from "@/features/platform/form-parse";
import { type NoticeRedirect, revalidateWithNotice } from "@/features/platform/navigation";
import { defineAction } from "@/features/platform/server-action";
import { diverTranslator } from "@/i18n/messages";
import { DIVER_LOCALES, type DiverLocale, toDiverLocale } from "@/i18n/settings";
import {
  DEFAULT_WHATSAPP_TEMPLATE_NAME,
  metaLanguageCode,
  whatsAppRecipient,
} from "@/lib/messages/notifications";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";

/**
 * Connect, test, and disconnect a shop's own WhatsApp Business sender (docs ADR
 * 20260802-whatsapp-cloud-api-per-shop).
 *
 * Two rules run through all three actions. The gate is re-checked against live
 * roles on every mutation, never inferred from the page having rendered — a
 * demoted manager loses this surface immediately. And the access token travels
 * one way only: in through the form, sealed straight into the row, and never
 * back out to a response, a redirect parameter, or a log line.
 */

/**
 * Notices are codes; `page.tsx` picks the words (ADR 20260731-domain-layer-copy-leaks).
 *
 * Spelled lower-case kebab, because on this page the code *is* the message-bundle
 * key — the banner renders `whatsapp.notice.<code>` — so a fork between the two
 * spellings shows a staffer nothing at all (src/lib/platform/staff-notices.ts).
 *
 * Exported so `page.tsx` can type its tone map `Record<NoticeCodeOf<Notice |
 * WhatsAppConnectRefusal>, NoticeTone>`: a member added here with no tone entry
 * there used to render no banner at all, silently and green.
 */
export type Notice =
  | "connected"
  | "signup-unavailable"
  | "signup-failed-exchange"
  | "signup-failed-register"
  | "signup-failed-subscribe"
  | "signup-failed-template"
  | "signup-busy"
  | "disconnected"
  | "tested"
  | "test-failed"
  | "invalid"
  | "not-authorized"
  | "no-account"
  | "encryption-key-unset"
  | "encryption-key-invalid"
  | "phone-number-already-connected";

/**
 * What Meta's Embedded Signup popup hands back. All three are opaque ids from
 * Meta, not shop input — validated only for shape, because a value that is not
 * one of these will simply fail the exchange a moment later.
 */
const signupSchema = z.object({
  code: single(z.string().trim().min(10).max(2_000), ""),
  wabaId: single(
    z
      .string()
      .trim()
      .regex(/^\d{5,32}$/),
    "",
  ),
  phoneNumberId: single(
    z
      .string()
      .trim()
      .regex(/^\d{5,32}$/),
    "",
  ),
});

const testSchema = z.object({
  testPhone: single(z.string().trim().min(1).max(40), ""),
});

async function settingsPath(): Promise<{ shopId: string; personId: string; path: string }> {
  const session = await requireStaffSession();
  return {
    shopId: session.user.shopId,
    personId: session.user.personId,
    path: shopPath(session.user.shopSlug, "settings", "whatsapp"),
  };
}

/**
 * `WhatsAppConnectRefusal` rides along beside `Notice` because `src/db` answers
 * in its own snake_case domain spelling; `noticeUrl` normalises it to the kebab
 * the bundle key uses, so the refusal arrives worded rather than silent.
 */
const done: NoticeRedirect<Notice | WhatsAppConnectRefusal | WhatsAppSignupOutcome> =
  revalidateWithNotice;

/**
 * Finish an Embedded Signup: exchange Meta's one-time code for the shop's
 * business token, register and subscribe the number, provision the courtesy
 * template, and store the result sealed.
 *
 * The shop never sees or types a credential — that is the whole point of moving
 * off the paste-your-own-token flow. The code is single-use and short-lived, so
 * a replayed submission fails at Meta rather than minting a second connection.
 */
export const completeWhatsAppSignupAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { shopId, personId, path } = await settingsPath();
    const db = ctx.db;
    if (!(await canPersonManageMessagingSettings(db, shopId, personId))) {
      done(path, "not-authorized");
    }

    const config = whatsAppSignupConfigFromEnvironment();
    if (!config) done(path, "signup-unavailable");

    const parsed = parseForm(signupSchema, ctx.form);
    if (!parsed.ok) done(path, "invalid");

    const shop = await getShopById(db, shopId);
    // The template is submitted in the shop's own diver-facing language, with its
    // words coming from the diver bundle — a diver is who eventually reads them.
    const templateLocale = toDiverLocale(shop?.defaultLocale);
    const templateCopy = (locale: DiverLocale) => {
      const diverT = diverTranslator(locale);
      return {
        body: diverT("notifications.whatsappTemplate.body"),
        exampleShopName: diverT("notifications.whatsappTemplate.exampleShopName"),
        exampleMessage: diverT("notifications.whatsappTemplate.exampleMessage"),
      };
    };

    // Exchange and confirm the number is in the WABA first, then claim the shop,
    // the WABA and the number, then register: the one order in which a junk code
    // learns nothing about other shops and no Connect that will be
    // refused ever mints a PIN. The order and the
    // locks live in `completeWhatsAppSignup`; this action only words the outcome.
    const outcome = await completeWhatsAppSignup(
      db,
      {
        shopId,
        ...parsed.data,
        templateName: DEFAULT_WHATSAPP_TEMPLATE_NAME,
        templateLanguage: metaLanguageCode(templateLocale),
        templateCopy: templateCopy(templateLocale),
        // Every other language DiveDay writes, so each diver reads the wrapper in theirs.
        otherLanguages: DIVER_LOCALES.filter((locale) => locale !== templateLocale).map(
          (locale) => ({
            language: metaLanguageCode(locale),
            copy: templateCopy(locale),
          }),
        ),
      },
      config,
    );
    done(path, outcome);
  },
});

/**
 * Send one real template message to a number the staff member controls.
 *
 * This exists because everything else about this connection is unverifiable
 * guesswork until a message actually lands: whether the token has the right
 * scope, whether the template cleared review, whether the language code matches
 * the approval. Saving credentials proves none of it, so a shop that only
 * "saved" has no idea whether divers will hear from them until a boat is
 * already booked.
 */
export const testWhatsAppAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { shopId, personId, path } = await settingsPath();
    const db = ctx.db;
    if (!(await canPersonManageMessagingSettings(db, shopId, personId))) {
      done(path, "not-authorized");
    }

    const parsed = parseForm(testSchema, ctx.form);
    if (!parsed.ok) done(path, "invalid");
    // Rejected here rather than by Meta, so a mistyped local number reads as
    // "check the details" instead of a provider error the shop can't act on.
    if (!whatsAppRecipient(parsed.data.testPhone)) done(path, "invalid");

    const account = await getShopWhatsAppAccount(db, shopId);
    if (!account) done(path, "no-account");
    const provider = whatsAppProviderForAccount(account);
    if (!provider) done(path, "encryption-key-unset");

    const shop = await getShopById(db, shopId);
    // A real diver would read this if it were a live send, so like the template
    // body it comes from the diver bundle rather than being written here.
    const testBody = diverTranslator(toDiverLocale(shop?.defaultLocale))(
      "notifications.whatsappTemplate.testMessage",
    );
    const delivery = await provider.send({
      to: parsed.data.testPhone,
      shopName: shop?.name ?? "DiveDay",
      // Deliberately shaped like a real courtesy message rather than the word
      // "test": it proves the same template, the same two variables, and the same
      // parameter sanitising that a live reminder will use.
      body: testBody,
    });
    if (delivery.status !== "sent") done(path, "test-failed");

    await markShopWhatsAppVerified(db, shopId, nowDate());
    done(path, "tested");
  },
});

export const disconnectWhatsAppAction = defineAction({
  gate: "staff",
  run: async (ctx, _input) => {
    const { shopId, personId, path } = await settingsPath();
    const db = ctx.db;
    if (!(await canPersonManageMessagingSettings(db, shopId, personId))) {
      done(path, "not-authorized");
    }
    const removed = await disconnectShopWhatsAppAccount(db, shopId);
    done(path, removed ? "disconnected" : "no-account");
  },
});
