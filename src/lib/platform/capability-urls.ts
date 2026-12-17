/**
 * What counts as a capability URL, and how to strip the credential out of one, shared by the
 * browser telemetry wrappers and `trackEvent`. `src/app/observability.routes.test.ts` holds the
 * prefixes against the `src/app/(token)/<prefix>/[token]` directories on disk.
 */
export const CAPABILITY_ROUTE_PREFIXES = [
  "waivers",
  "ready",
  "recap",
  "verify",
  "reset-password",
  "email-sign-in",
  "diver-sign-in",
  "invite",
  // Proves control of the address that becomes Reply-To on diver mail.
  "confirm-contact",
  "claim",
  // The longest-lived credential: a calendar client re-fetches it unattended.
  "calendar",
  "preview",
  // No unsubscribe purpose expires, so a leaked token works until used.
  "unsubscribe",
  // Opens nothing without a crew session, but names a boat.
  "b",
  "board",
  "group",
  "join",
  "answers",
  "boat-list",
] as const;

/**
 * Query parameters that carry a capability token, checked on any path: the schedule-confirmation
 * `?booking=` sits on a path no prefix matches.
 */
export const CAPABILITY_QUERY_PARAMS = [
  "booking",
  /** Not a bearer token, but it pairs a person id with the level they hold: data minimisation. */
  "gate",
  /** The booking handoff; `booking-handoff.test.ts` asserts it is blanked. */
  "handoff",
  /**
   * The hidden-course preview: it says "this shop holds this draft", the very disclosure the gate
   * prevents (`course-preview-gate.test.ts`).
   */
  "preview",
  /** A setup link, a working sign-up door until spent (`setup-links.test.ts`). */
  "setup",
  /** The founder's demo-quiet key (`quiet-demo-device.test.ts`). */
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
 * Rewrites any capability-prefix path (URL-encoded variants included) to its template and blanks
 * every capability query param on any path. Fails closed on an unparseable URL.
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
