/**
 * What counts as a capability URL, and how to strip the credential out of one.
 *
 * Lives in `src/lib` rather than beside the telemetry clients because it is
 * framework-free string logic with two consumers on opposite sides of the
 * layer boundary: the browser SDK wrappers in `src/app/observability.ts`
 * (which re-exports everything here, so every existing import still resolves),
 * and `trackEvent` in `src/lib/platform/analytics.ts`, whose `beforeSend` hook redacts
 * the page URL Vercel's *server* analytics composes for itself. `src/lib` may not import
 * `src/app` (`pnpm check:architecture`), and the two halves must agree on what
 * a capability URL is, so the definition belongs on this side.
 */
/**
 * Bearer-capability routes whose path segment after the prefix is a
 * replayable credential, never an identifier safe to leave in telemetry.
 *
 * Exported for `observability.test.ts`, which asserts this list against the
 * `src/app/<prefix>/[token]` directories actually on disk. Keeping the two in
 * agreement by review alone is what let `/unsubscribe/[token]` ship
 * unredacted — it was the tenth such route and had never been added here — so
 * the filesystem, not this array and not a prose list in a runbook, is the
 * source of truth a new capability route has to survive.
 */
export const CAPABILITY_ROUTE_PREFIXES = [
  "waivers",
  "ready",
  "recap",
  // Account-lifecycle tokens (20260725-account-lifecycle-emails):
  // /verify/[token] and /reset-password/[token]. /forgot-password carries no
  // token in its URL (the email is a POST body field), so it needs none of
  // this.
  "verify",
  "reset-password",
  "email-sign-in",
  // A diver's emailed sign-in link (ADR 20261125-diver-sign-in): spent by the
  // tap that signs them in to one shop's pages.
  "diver-sign-in",
  // Staff-invite acceptance token (20260726-staff-invite-accounts).
  "invite",
  // Shop contact-email confirmation: /confirm-contact/[token]
  // proves control of the front-desk address that becomes Reply-To on diver
  // mail, so a leaked copy is a working proof for somebody else's inbox
  // until it is used or expires.
  "confirm-contact",
  // Party seat-claim token (20260804-seat-claim-links): /claim/[token] lets
  // one party member take over one seat, so a leaked copy is a working
  // identity-takeover link for that seat until it is used or revoked.
  "claim",
  // Staff calendar-subscription feed token (ADR
  // 20260730-calendar-feed-subscriptions, owned by src/features/crew-and-boats/calendar-sync).
  // `/calendar/[token]` sits outside `/shop` so no session gate applies and the
  // URL *is* the capability — its own route handler says so verbatim. It is the
  // longest-lived credential of the set: a calendar client re-fetches the same
  // URL unattended for as long as the subscription exists, so one leaked copy
  // in telemetry replays the whole shop's schedule indefinitely.
  "calendar",
  // A prospect's preview link (ADR 20261116-demo-previews): `/preview/[token]`
  // signs whoever holds it into one demo shop of seeded divers for a week.
  "preview",
  // Email unsubscribe and stop tokens (the five unsubscribe purposes of
  // `capabilities`, all resolved by /unsubscribe/[token]). Found missing by
  // the OPS-L1 review: the tenth capability route, and the only one this list
  // had never covered. The capability it grants is the narrowest of the set —
  // stop these emails, and the page reveals only a shop name — but no purpose
  // expires (`CAPABILITY_POLICY`), so an exposed token works until it is used
  // or its subject goes, which is a longer life than anything else here.
  "unsubscribe",
  // A boat's tag (`/b/[token]`): it opens nothing without a crew session, but
  // the token names a boat, so it stays out of telemetry like the rest.
  "b",
  // The Dock Board (`/board/[token]`): a standing link to a screen of today's
  // first names, kept until the shop makes a new one or turns it off.
  "board",
  // A trip leader's group list (glossary, "Group list"): the leader's page,
  // the shared join link, a diver's own answers and the boat's list. Each
  // opens one group's names and answers to whoever holds it.
  "group",
  "join",
  "answers",
  "boat-list",
] as const;

/**
 * Query parameters that carry a bearer capability token directly, rather than
 * as a path segment — the schedule-confirmation page's `?booking=<token>`
 * (CR-002/CR-003's `confirm` capability, minted by `issueBookingCapability`
 * and threaded through `src/app/s/[shopSlug]/trips/[id]/actions.ts`,
 * including Stripe's checkout return URL). A security review of the original
 * CR-001 fix found this token reaching Analytics/Speed Insights unredacted —
 * the path-prefix check alone never inspects query parameters at all, and
 * `/s/[shopSlug]/trips/[id]` doesn't match any capability prefix. Same
 * "value is a replayable credential" reasoning as the path prefixes above,
 * checked independently of them so it still catches the token even on a path
 * that isn't itself capability-prefixed.
 */
const CAPABILITY_QUERY_PARAMS = [
  "booking",
  /**
   * `?gate=` is not a bearer token — the signature (`signTripAdmissionGate`,
   * src/lib/bookings/trip-admission-gate.ts) unlocks a *sentence*, not a resource, and
   * verification is bound to an id already in the path. It is redacted anyway,
   * for what the value says rather than what it opens: on the diver-record
   * refusal the URL is `/shop/<slug>/divers/<personId>?notice=trip-prerequisite
   * &gate=certification_insufficient-<required>-<held>~….<hmac>` — a person
   * id sitting next to the certification level that person actually holds.
   * Forwarding that pair to Analytics and Sentry breadcrumbs is a data-
   * minimisation failure whatever the signature does, and the redaction costs
   * nothing (found by the security review of the 2026-08-15 `noticeUrl` change,
   * which routed this param through a shared builder and so made it worth
   * asking where it ends up).
   */
  "gate",
  /**
   * The booking handoff (ADR 20260906-before-you-ask, decision 3): a
   * ten-minute bearer credential over a diver's booking, carried on the
   * public trip page as `?handoff=`. `booking-handoff.test.ts` imports
   * `HANDOFF_QUERY_PARAM` and asserts this list blanks it, so the two
   * cannot drift.
   */
  "handoff",
  /**
   * The hidden-course preview: a ten-minute signature over one
   * shop's one draft course, carried on the public course page as `?preview=`.
   *
   * Redacted for what it *says*, like `?gate=` above, rather than for what it
   * opens — possession still meets the page's own live per-shop staff check and
   * still renders `notFound()`. But the one fact the token carries is *this
   * shop is holding this draft*, which is the entire disclosure the capability
   * exists to prevent, and an unredacted URL hands it to CloudWatch RUM, the
   * web-vitals beacon and Sentry breadcrumbs — every one of which runs on
   * `/s/**` through the root layout's `<Observability />`. Closing an oracle at
   * the edge and then posting the answer to three telemetry pipelines is not
   * closing it.
   *
   * `course-preview-gate.test.ts` imports `COURSE_PREVIEW_PARAM` and asserts
   * this list blanks it, so the two cannot drift — the pattern `handoff` above
   * already uses.
   */
  "preview",
  /**
   * A setup link's token (ADR 20261009-single-use-setup-links):
   * `/onboard?setup=<token>` is the only way a shop gets created. The token is
   * single-use and expires, but until it is spent a copy in a telemetry
   * pipeline is a working sign-up door for anyone who can read that pipeline.
   * `src/lib/shop-setup/setup-links.test.ts` imports `SETUP_LINK_PARAM` and asserts this
   * list blanks it, so the two cannot drift.
   */
  "setup",
  /**
   * The founder's demo-quiet key (`src/features/demo/quiet-demo-device.ts`), carried as
   * `/api/demo/quiet?key=<key>`. It opens nothing but a quiet browser, and it is
   * still a standing secret. `quiet-demo-device.test.ts` asserts it is blanked.
   */
  "key",
] as const;

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Rewrites any `CAPABILITY_ROUTE_PREFIXES` path — `/waivers/<token>`,
 * `/ready/<token>`, `/recap/<token>`, `/verify/<token>`,
 * `/reset-password/<token>`, `/invite/<token>`, `/claim/<token>`,
 * `/calendar/<token>`, `/unsubscribe/<token>` (and any
 * URL-encoded variant of those prefixes) — to its template form, and
 * redacts any `CAPABILITY_QUERY_PARAMS` value on *any* path, so
 * Analytics/Speed Insights never receive a raw capability regardless of
 * whether it travels as a path segment or a query parameter. Fails closed on
 * an unparseable URL — better to drop a URL we can't inspect than risk
 * forwarding a token we failed to recognize.
 */
export function redactCapabilityUrl(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl, "https://redact.invalid");
  } catch {
    return "[unparseable]";
  }
  const segments = url.pathname.split("/").filter(Boolean);
  const decoded = segments.map((segment) => decodeSegment(segment).toLowerCase());
  if (decoded[0] === "api" && decoded[1] === "wallet") return "/api/wallet/[redacted]";
  const first = segments.length >= 2 ? decodeSegment(segments[0] ?? "").toLowerCase() : "";
  const prefix = CAPABILITY_ROUTE_PREFIXES.find((candidate) => candidate === first);
  if (prefix) return `/${prefix}/[token]`;

  let redactedQuery = false;
  for (const param of CAPABILITY_QUERY_PARAMS) {
    if (url.searchParams.has(param)) {
      url.searchParams.set(param, "[token]");
      redactedQuery = true;
    }
  }
  return redactedQuery ? `${url.pathname}${url.search}` : rawUrl;
}
