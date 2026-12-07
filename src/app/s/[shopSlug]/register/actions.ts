"use server";

import { after } from "next/server";
import { z } from "zod";

import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import {
  deliverSelfRegistrationWaiver,
  registerDiverAtShop,
} from "@/features/people/self-registration";
import { selfRegistrationReleaseDelivery } from "@/features/people/self-registration-delivery";
import { blankAsAbsent, parseForm } from "@/features/platform/form-parse";
import { defineTokenAnswer, publicDoor } from "@/features/platform/token-action";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { RENTAL_FIT_TEXT_LIMITS } from "@/lib/gear/rentals";
import {
  hasContactPath,
  SELF_DECLARED_AGENCIES,
  SELF_DECLARED_LEVELS,
  SELF_REGISTRATION_DONE,
  type SelfRegistrationFormState,
} from "@/lib/people/self-registration";
import { log } from "@/lib/platform/log";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";

const registrationSchema = z.object({
  // Blank reads as absent, and a name is required.
  fullName: z.preprocess((value) => value || undefined, z.string().trim().min(1).max(120)),
  email: blankAsAbsent(z.email().max(200)),
  phone: blankAsAbsent(z.string().trim().max(30)),
  agency: blankAsAbsent(z.enum(SELF_DECLARED_AGENCIES)),
  level: blankAsAbsent(z.enum(SELF_DECLARED_LEVELS)),
  identifier: blankAsAbsent(z.string().trim().max(120)),
  // The fit forms' own cap, imported rather than restated: these three sizes
  // land in `rental_fit_profiles` (`registerDiverAtShop`), and every later
  // reader of those columns caps at `RENTAL_FIT_TEXT_LIMITS.size` and re-posts
  // what is stored — so a wider bound here would store a size the diver's own
  // gear form could not save back.
  wetsuitSize: blankAsAbsent(z.string().trim().max(RENTAL_FIT_TEXT_LIMITS.size)),
  bootSize: blankAsAbsent(z.string().trim().max(RENTAL_FIT_TEXT_LIMITS.size)),
  finSize: blankAsAbsent(z.string().trim().max(RENTAL_FIT_TEXT_LIMITS.size)),
});

export type { SelfRegistrationFormState };

/**
 * **The counter's QR, submitted**.
 *
 * `shopSlug` is bound server-side from the page's own URL param, never taken
 * from the form — the discipline every public write on this namespace uses.
 *
 * ### Every failure here is about the submission, never about the person
 *
 * A missing name, an unreadable email, a rate limit, a shop that does not
 * exist: those the visitor may see. "We already have you" and "your answers
 * need a doctor" they may not, because an anonymous visitor who could tell
 * those apart could type any address and learn who dives with this shop
 * (`src/lib/people/self-registration.ts`).
 *
 * So there is exactly one success return, and `registerDiverAtShop` gives this
 * action nothing else to branch on even if a future edit wanted to.
 *
 * ### Three buckets, and the order between them matters
 *
 * Per **IP** catches one visitor spraying addresses, and it is checked first so
 * that a request the wide net was going to refuse never spends a shop token.
 * Per **shop** is what stops a QR card in a busy lobby — or one determined
 * visitor — from being every other shop's problem: a single global bucket would
 * let one counter starve the rest. Both key on the *slug*, before any database
 * read, so a flood costs a hash rather than a query. Per **recipient address**
 * is the third, and unlike the other two an empty bucket drops the *send* and
 * keeps the registration.
 */
export const registerAtShopAction = defineTokenAnswer({
  door: publicDoor(z.string()),
  takes: "state",
  run: async (shopSlug, _input, { form: formData }): Promise<SelfRegistrationFormState> => {
    const t = diverTranslator(await requestLocale());
    const ip = await clientIp();
    // **The wide net first, and only then the shop's own bucket.** Spending a
    // shop token on a request the IP bucket was going to refuse is what let one
    // address drain a counter's 120/hr allowance and leave a real walk-in
    // throttled — the exact denial the shop bucket exists to prevent
    //. Every other paired bucket in
    // `src/lib/platform/rate-limit.ts` goes this way round for the same reason.
    if (
      !(await checkRateLimit(rateLimitKey("self-register-ip", ip), RATE_LIMITS.selfRegisterByIp))
        .allowed
    ) {
      return { error: t("common.rateLimited") };
    }
    if (
      !(
        await checkRateLimit(
          rateLimitKey("self-register-shop", shopSlug),
          RATE_LIMITS.selfRegisterByShop,
        )
      ).allowed
    ) {
      return { error: t("common.rateLimited") };
    }

    // Decide agency first. Optional hidden fields are irrelevant to an uncertified
    // submission, including malformed stale values or files in a crafted POST.
    // Match blankAsAbsent's existing first-entry parsing for repeated fields.
    const agency = formData.get("agency");
    const uncertified = agency === null || agency === "";
    const relevantForm = new FormData();
    for (const [name, value] of formData) {
      if (uncertified && (name === "level" || name === "identifier")) continue;
      relevantForm.append(name, value);
    }
    const parsed = parseForm(registrationSchema, relevantForm);
    if (!parsed.ok) return { error: t("register.invalid") };
    if (!hasContactPath(parsed.data)) return { error: t("register.contactRequired") };

    const db = await getDb();
    const shop = await getShopBySlug(db, shopSlug);
    // Counter sign-up switched off on Features: the page is gone, and a
    // hand-built post puts nobody on file.
    if (!shop?.selfRegistrationEnabled) return { error: t("register.unavailable") };

    // Whether the release goes out at all, decided per recipient: a bucket on
    // the address or number being *written to*, and for a text (billed to the
    // shop) the shop's own country, no demo shop, and a daily cap.
    // Every refusal drops the send and keeps the registration: a mail-bombing
    // bucket must never become a registration-blocking one.
    const email = parsed.data.email?.trim().toLowerCase() ?? null;
    const delivery = await selfRegistrationReleaseDelivery(shop, {
      email,
      phone: parsed.data.phone ?? null,
    });

    const { personId } = await registerDiverAtShop(db, {
      shopId: shop.id,
      fullName: parsed.data.fullName,
      // Null for a phone-only walk-in, who is deliberately never matched — see
      // `SelfRegistrationInput.email`.
      email,
      phone: parsed.data.phone,
      certification:
        parsed.data.agency && parsed.data.level
          ? {
              agency: parsed.data.agency,
              level: parsed.data.level,
              identifier: parsed.data.identifier,
            }
          : undefined,
      fit:
        parsed.data.wetsuitSize || parsed.data.bootSize || parsed.data.finSize
          ? {
              wetsuitSize: parsed.data.wetsuitSize,
              bootSize: parsed.data.bootSize,
              finSize: parsed.data.finSize,
            }
          : undefined,
    });

    // **Delivery happens after the visitor already has their answer.** A new
    // diver's release is a real SES round trip; a returning diver whose release
    // still stands sends nothing at all. Left on the request path that gap is a
    // measurable person-enumeration oracle — the one thing this page is shaped to
    // deny — so both submissions return on the same work
    // (`deliverSelfRegistrationWaiver`). A stalled or
    // failed send must never reach the visitor either; the shop sees the pending
    // release on its own surfaces. What happened is logged by code and shop id
    // only, never the address or number.
    after(async () => {
      if (delivery !== "send") {
        // A spent daily cap is the one skip that may be someone pumping texts
        // through this shop's QR, so it is the one an operator is told about.
        log("self_registration.release_skipped", delivery === "shop_text_cap" ? "warn" : "info", {
          shopId: shop.id,
          outcome: delivery,
        });
        return;
      }
      try {
        await deliverSelfRegistrationWaiver(await getDb(), { shopId: shop.id, personId });
      } catch {
        log("self_registration.release_failed", "warn", {
          shopId: shop.id,
          outcome: "delivery_threw",
        });
      }
    });

    return { status: SELF_REGISTRATION_DONE };
  },
});
