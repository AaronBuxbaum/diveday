import { getDb } from "@/db/client";
import type { SetupRequest } from "@/db/schema";
import { markSetupRequestNotified } from "@/features/reports/funnel";
import { issueSetupLink } from "@/features/shop-setup/setup-links";
import { notify, publicAppUrl } from "@/lib/messages/notifications";
import { trackEvent } from "@/lib/platform/analytics";
import { readEnv } from "@/lib/platform/env";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";
import { log } from "@/lib/platform/log";
import { ONBOARDING_EMAIL } from "@/lib/platform/platform-mail";
import { eventSource } from "@/lib/reports/funnel";
import { setupLinkPath } from "@/lib/shop-setup/setup-links";
import { SETUP_CURRENT_SYSTEMS, type SetupCurrentSystem } from "@/lib/shop-setup/setup-requests";

/**
 * What happens after a set-up request is stored: the `setup_requested` event,
 * and the mail to the onboarding inbox (ADR 20261007-setup-request-form),
 * carrying the request's single-use setup link (ADR
 * 20261009-single-use-setup-links). The founder is the only reader of that
 * inbox, which is what makes minting here a founder-only act: a requester
 * never sees the link unless the founder sends it.
 *
 * **No `"use server"` here, and there must never be one** — the same reason
 * `src/app/actions/demo-instrumentation.ts` sits beside its action: every
 * exported function of a `"use server"` module is a public endpoint, and this
 * one takes a whole row, so exported from the action's module it would let
 * anyone mail the onboarding inbox whatever they liked with no row behind it.
 * As a plain module it is reachable only from the action that stored the row.
 *
 * **Every failure is swallowed**, each observer on its own: it runs in
 * `after()`, the reader is already on the thank-you page, and the row is the
 * durable copy. A mail that did not leave keeps `notified_at` null, which the
 * founder digest counts.
 */
export async function announceSetupRequest(request: SetupRequest): Promise<void> {
  try {
    // The row's source is already clamped; clamped again so a type that came
    // off the database can never widen what the event vocabulary accepts.
    await trackEvent({ name: "setup_requested", source: eventSource(request.source) });
  } catch (error) {
    log("setup_request.event_failed", "warn", { errorCode: errorCodeOf(error) });
  }

  const link = await mintSetupLink(request);

  try {
    const delivery = await notify({
      kind: "operator_alert",
      event: "setup_request",
      setupRequestId: request.id,
      to: ONBOARDING_EMAIL,
      shopName: request.shopName,
      region: request.region,
      runsBoat: request.runsBoat,
      runsShore: request.runsShore,
      runsPool: request.runsPool,
      currentSystem: currentSystemOf(request.currentSystem),
      ...(request.currentSystemGuide ? { currentSystemGuide: request.currentSystemGuide } : {}),
      contactName: request.contactName,
      contactEmail: request.email,
      contactPhone: request.phone ?? undefined,
      source: request.source,
      requestLocale: request.locale,
      ...(link ? { setupUrl: link.url, setupUrlExpiresAt: link.expiresAt } : {}),
      // No Reply-To: the address was typed into a public form and
      // nothing has proved who owns it, and this mail carries a setup link. The
      // founder writes to it from the body, a new mail without the link.
    });
    if (delivery.status === "sent") await markSetupRequestNotified(await getDb(), request.id);
    // A workstation has no mail to read, so the link is printed for the
    // developer instead. Never on a deployment: there the mail is the only
    // place the token exists outside its hash.
    else if (link && inlinedEnvironment.NODE_ENV !== "production" && !readEnv("DATABASE_URL")) {
      console.info(`announceSetupRequest: setup link for ${request.shopName}: ${link.url}`);
    }
  } catch (error) {
    log("setup_request.mail_failed", "error", { errorCode: errorCodeOf(error) });
  }
}

/**
 * The request's setup link, or null when there is no public origin to build it
 * on or the mint failed. The mail goes either way: a request the founder can
 * read without a link is still a request, and the founder can mint another
 * by filling the set-up form in for the shop.
 */
async function mintSetupLink(
  request: SetupRequest,
): Promise<{ url: string; expiresAt: Date } | null> {
  const origin = publicAppUrl();
  if (!origin) return null;
  try {
    const issued = await issueSetupLink(await getDb(), { setupRequestId: request.id });
    return {
      url: new URL(setupLinkPath(issued.token), `${origin}/`).toString(),
      expiresAt: issued.expiresAt,
    };
  } catch (error) {
    log("setup_request.link_failed", "error", { errorCode: errorCodeOf(error) });
    return null;
  }
}

/**
 * The thrown value's class name and nothing else: an SES rejection's message
 * names the recipient, so the message never reaches a log line.
 */
function errorCodeOf(error: unknown): string {
  return error instanceof Error ? error.name : "unknown_error";
}

function currentSystemOf(value: string): SetupCurrentSystem | undefined {
  return (SETUP_CURRENT_SYSTEMS as readonly string[]).includes(value)
    ? (value as SetupCurrentSystem)
    : undefined;
}
