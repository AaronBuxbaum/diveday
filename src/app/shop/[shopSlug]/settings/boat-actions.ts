"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { recordShopActivity } from "@/db/day/shop-activity";
import { sendNotification } from "@/db/messages/notifications";
import {
  getShopById,
  setShopEmergencyReference,
  setShopShoreAlertContact,
} from "@/db/shop-setup/shops";
import { confirmContactLinkPath } from "@/features/people/contact-email-confirmation";
import { checkbox, text } from "@/features/platform/form-parse";
import { defineAction, land, type NoticeOf } from "@/features/platform/server-action";
import { issueShoreAlertConfirmation } from "@/features/safety/shore-alert-tokens";
import { toDiverLocale } from "@/i18n/settings";
import { publicAppUrl } from "@/lib/messages/notifications";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { MAX_EMERGENCY_LINES, normalizeEmergencyReference } from "@/lib/safety/emergency-reference";
import { nextShoreAlertContact } from "@/lib/safety/shore-alert-contact";
import { nowDate } from "@/lib/time/clock";
import { SETTINGS_GATE } from "./action-gates";

/**
 * The reference's fixed lines, the shore contact's alert address and its
 * consent box (H-20261014-stale-roll-call-recipients), plus a numbered label and phone per contact on the
 * catch-all.
 */
const emergencyForm = z
  .object({
    emergencyVessel: text(),
    emergencyShoreContact: text(),
    emergencyPlan: text(),
    shoreAlertEmail: text(),
    shoreAlertConsent: checkbox(),
    /** The address the box was drawn ticked for; "" when it was drawn empty. */
    shoreAlertConsentFor: text(),
  })
  .catchall(text());

/**
 * **The numbers a crew dials during** — chamber, dive-accident hotline,
 * coastguard, vessel, shore contact and the shop's own plan (issue #688).
 *
 * Free text throughout, and DiveDay validates only that a line has something to
 * dial. The nearest chamber differs by dock and the hotline differs by country,
 * so any shape this imposed would be wrong somewhere — and a wrong number on
 * the one screen a crew reads offshore is worse than an empty one.
 *
 * The one exception is the shore contact's alert address (H-20261014-stale-roll-call-recipients), which
 * DiveDay sends to: it must be an address, and it saves only with the box
 * that records the shore contact agreed to hear, drawn for that address
 * (`shoreAlertConsentFor`; a changed address never inherits the old tick).
 * Either refusal saves nothing, so the reference and the address never
 * half-land. A new or changed address is sent a link to confirm it
 * (`sendShoreAlertConfirmation`; alerts go from the save, #4060); a demo shop sends nothing.
 */
export const saveEmergencyReferenceAction = defineAction({
  gate: [SETTINGS_GATE],
  input: emergencyForm,
  async run({ db, shopId, personId, path }, form) {
    const page = path("settings", "emergency-reference");
    const current = await getShopById(db, shopId);
    const shore = nextShoreAlertContact({
      current: {
        email: current?.shoreAlertEmail ?? null,
        consentAt: current?.shoreAlertConsentAt ?? null,
        consentByPersonId: current?.shoreAlertConsentByPersonId ?? null,
        confirmedAt: current?.shoreAlertConfirmedAt ?? null,
      },
      email: form.shoreAlertEmail,
      consented: form.shoreAlertConsent,
      consentFor: form.shoreAlertConsentFor,
      actorPersonId: personId,
      now: nowDate(),
    });
    if (!shore.ok) {
      return shore.reason === "invalid_email"
        ? land(page, "shore-alert-invalid")
        : land(page, "shore-alert-consent-missing");
    }
    const reference = normalizeEmergencyReference({
      lines: Array.from({ length: MAX_EMERGENCY_LINES }, (_, index) => ({
        label: (form[`emergencyLabel-${index}`] ?? "").slice(0, 80),
        phone: (form[`emergencyPhone-${index}`] ?? "").slice(0, 40),
      })),
      vessel: form.emergencyVessel.slice(0, 120),
      shoreContact: form.emergencyShoreContact.slice(0, 160),
      plan: form.emergencyPlan.slice(0, 2000),
    });
    const shop = await setShopEmergencyReference(db, shopId, reference);
    // An unchanged address is left alone rather than written back: a write of
    // what this request read would undo a confirmation that landed meanwhile.
    if (shore.change === "unchanged") return land(page, "emergency-saved");

    await setShopShoreAlertContact(db, shopId, shore.value);
    await recordShopActivity(db, {
      shopId,
      actorPersonId: personId,
      write: { code: `shore_alert_contact_${shore.change}` },
    });
    if (shore.change === "cleared") return land(page, "shore-alert-cleared");
    const named = shop ?? current;
    return land(
      page,
      await confirmationNotice(named ? { ...named, shoreAlertEmail: shore.value.email } : null),
    );
  },
});

/** "Send the link again" under an address still waiting for its confirmation. */
export const resendShoreAlertConfirmationAction = defineAction({
  gate: [SETTINGS_GATE],
  async run({ db, shopId, path }) {
    const page = path("settings", "emergency-reference");
    const shop = await getShopById(db, shopId);
    if (!shop?.shoreAlertEmail || shop.shoreAlertConfirmedAt) return land(page, "emergency-saved");
    return land(page, await confirmationNotice(shop));
  },
});

/** What `/settings/emergency-reference` can be told (`emergencyReferenceNoticeMessages`). */
export type EmergencyReferenceNotice = NoticeOf<
  typeof saveEmergencyReferenceAction | typeof resendShoreAlertConfirmationAction
>;

/** Sends the confirmation link when it may, and names the notice that says what happened. */
async function confirmationNotice(
  shop: {
    id: string;
    name: string;
    isDemo: boolean;
    defaultLocale: string;
    timezone: string;
    shoreAlertEmail: string | null;
  } | null,
): Promise<
  | "emergency-saved"
  | "shore-alert-saved-demo"
  | "shore-alert-confirmation-sent"
  | "shore-alert-confirmation-not-sent"
> {
  if (!shop?.shoreAlertEmail) return "emergency-saved";
  // A demo shop's owner login is anybody's: it sends nothing, the link included.
  if (shop.isDemo) return "shore-alert-saved-demo";
  const sent = await sendShoreAlertConfirmation({ ...shop, shoreAlertEmail: shop.shoreAlertEmail });
  return sent ? "shore-alert-confirmation-sent" : "shore-alert-confirmation-not-sent";
}

/**
 * Mints a confirmation link for the shop's shore address and sends it there,
 * and nowhere else (H-20261014-stale-roll-call-recipients security review). Rate-limited per shop, and per
 * recipient in the front desk confirmation's own bucket (issue #1288), so one
 * inbox has one hourly allowance whichever link the shop sends it (security
 * re-review #4): without them a save-and-resend loop is a branded-mail relay
 * to anybody's inbox. A refused or failed send leaves the address saved and
 * unconfirmed, which still receives alerts; the resend control is still there.
 */
async function sendShoreAlertConfirmation(shop: {
  id: string;
  name: string;
  defaultLocale: string;
  timezone: string;
  shoreAlertEmail: string;
}): Promise<boolean> {
  const origin = publicAppUrl();
  if (!origin) return false;
  const [byShop, byRecipient] = await Promise.all([
    checkRateLimit(
      rateLimitKey("shore-alert-confirmation", "shop", shop.id),
      RATE_LIMITS.contactConfirmationByShop,
    ),
    checkRateLimit(
      rateLimitKey("contact-confirmation", "recipient", shop.shoreAlertEmail.toLowerCase()),
      RATE_LIMITS.contactConfirmationByRecipient,
    ),
  ]);
  if (!byShop.allowed || !byRecipient.allowed) return false;
  const db = await getDb();
  const issued = await issueShoreAlertConfirmation(db, {
    shopId: shop.id,
    email: shop.shoreAlertEmail,
  });
  const delivery = await sendNotification(db, {
    kind: "address_confirmation",
    purpose: "shore_alert",
    shopId: shop.id,
    tokenId: issued.tokenId,
    to: shop.shoreAlertEmail,
    locale: toDiverLocale(shop.defaultLocale),
    shopName: shop.name,
    confirmUrl: new URL(confirmContactLinkPath(issued.token), `${origin}/`).toString(),
    expiresAt: issued.expiresAt,
    timezone: shop.timezone,
  });
  return delivery.status === "sent";
}
