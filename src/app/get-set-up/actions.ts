"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { getDb } from "@/db/client";
import { requestPricingOffer } from "@/features/money/pricing-offer";
import { formValue } from "@/features/platform/form-parse";
import { definePublicAnswer } from "@/features/platform/public-action";
import { countSetupRequestsSince, recordSetupRequest } from "@/features/reports/funnel";
import { recordSiteOutcome } from "@/features/reports/site-visits";
import { sendSetupRequestReceipt } from "@/features/shop-setup/setup-request-receipts";
import { requestLocale } from "@/i18n/request";
import { isOneOf } from "@/lib/platform/is-one-of";
import { log } from "@/lib/platform/log";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { recordFrom } from "@/lib/platform/typed-record";
import { eventSource, SET_UP_SENT_PATH } from "@/lib/reports/funnel";
import {
  parseSetupRequest,
  SETUP_CURRENT_SYSTEMS,
  SETUP_FIELDS,
  SETUP_HONEYPOT_FIELD,
  SETUP_REQUESTS_PER_HOUR,
  type SetupField,
  type SetupRequestFormState,
  setupSentPath,
  trippedHoneypot,
} from "@/lib/shop-setup/setup-requests";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
// A plain module, deliberately not a second server action — see its comment.
import { announceSetupRequest } from "./announce";

/** Long enough for any honest answer; a value past it is refused by the parser anyway. */
const ECHO_MAX = 400;

const setupForm = z.object({
  [SETUP_HONEYPOT_FIELD]: formValue(),
  source: formValue(),
});

function typed(form: FormData): Record<SetupField, string> {
  return recordFrom(SETUP_FIELDS, (field) => {
    const value = form.get(field);
    return typeof value === "string" ? value.slice(0, ECHO_MAX) : "";
  });
}

/**
 * Store one set-up request and send the reader to the thank-you page (ADR
 * 20261007-setup-request-form).
 */
export const submitSetupRequestAction = definePublicAnswer({
  takes: "state",
  input: setupForm,
  limits: [{ bucket: "setup-request", config: RATE_LIMITS.setupRequestByIp, per: "address" }],
  limited: ({ form }): SetupRequestFormState => ({
    formError: "rate_limited",
    values: typed(form),
  }),
  run: async (posted, { form }): Promise<SetupRequestFormState> => {
    const values = typed(form);
    if (trippedHoneypot(posted[SETUP_HONEYPOT_FIELD])) {
      // A count, so a bot wave shows in the drain; nothing it typed is logged.
      log("setup_request.honeypot_tripped", "info");
      // The same address a person with that answer gets, so the page tells the
      // bot nothing about whether it was caught.
      redirect(
        isOneOf(SETUP_CURRENT_SYSTEMS, values.currentSystem)
          ? setupSentPath(SET_UP_SENT_PATH, values.currentSystem, values.currentSystemGuide)
          : SET_UP_SENT_PATH,
      );
    }

    const parsed = parseSetupRequest(values);
    if (!parsed.ok) return { fieldErrors: parsed.fieldErrors, values };

    const everyone = await checkRateLimit(
      rateLimitKey("setup-request-global"),
      RATE_LIMITS.setupRequestGlobal,
    );
    if (!everyone.allowed) return { formError: "rate_limited", values };

    const db = await getDb();
    const hourAgo = new Date(nowDate().getTime() - HOUR_MS);
    if ((await countSetupRequestsSince(db, hourAgo)) >= SETUP_REQUESTS_PER_HOUR) {
      return { formError: "rate_limited", values };
    }

    const row = await recordSetupRequest(db, {
      ...parsed.data,
      source: eventSource(posted.source),
      locale: await requestLocale(),
      receiptPending: true,
      // Record the configured plan shown with this request.
      pricingPlan: (await requestPricingOffer()).plan,
    });
    after(() => announceSetupRequest(row));
    after(() => recordSiteOutcome("setup", "/get-set-up"));
    after(() => sendSetupRequestReceipt(row.id));

    // What they use today, and which system, and nothing else, ride to the next page.
    redirect(
      setupSentPath(SET_UP_SENT_PATH, parsed.data.currentSystem, parsed.data.currentSystemGuide),
    );
  },
});
