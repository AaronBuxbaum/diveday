/**
 * `APP_HOST` — the canonical public origin.
 *
 * That is `https://www.dive.day`: the apex 308-redirects to it, so an apex origin
 * here made every absolute URL the app wrote about itself (favicons, link
 * previews) a cross-origin one that the page's own CSP refused.
 *
 * Every bearer-token link DiveDay mails (waiver, ready, recap, verify, reset)
 * and the Stripe Connect OAuth callback are built from this, so it is derived
 * from server configuration and **never** from a request header: a
 * Host-header-derived origin is how a token link gets mailed pointing at
 * somebody else's server. A malformed value fails loudly here rather than
 * silently mis-linking.
 */

import { type Environment, liveEnvironment } from "@/lib/platform/env";

/**
 * DiveDay's own public origin. Compiled in rather than deployed as
 * configuration -- see `src/lib/platform/configured.ts` for why, and note that this is
 * the value a missing or blank `APP_HOST` resolves to. `APP_HOST` overrides it,
 * which is what a fork, a staging deploy, or the e2e build uses.
 */
export const APP_ORIGIN = "https://www.dive.day";

/** The configured origin before validation: the override, or DiveDay's own. */
function appHost(env: Environment): string {
  return env.APP_HOST?.trim() || APP_ORIGIN;
}

/** A server-only canonical origin for bearer-token links; never derive this from a request header. */
export function publicAppUrl(env: Environment = liveEnvironment()): string {
  const result = checkPublicHost(appHost(env), env.NODE_ENV === "production");
  if (result.status === "valid") return result.origin;
  throw new Error(
    `Invalid APP_HOST configuration (${result.reason}): use a bare https:// origin with no path, query or credentials, got "${result.value}".`,
  );
}

export type PublicHostProblem =
  | "not_a_url"
  | "not_https"
  | "has_credentials"
  | "has_path"
  | "has_query";

export type PublicHostCheck =
  | { status: "valid"; origin: string }
  | { status: "invalid"; reason: PublicHostProblem; value: string };

function isLoopbackHostname(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

/**
 * APP_HOST feeds bearer-token links and the Stripe Connect OAuth callback, so a
 * malformed value (wrong scheme, embedded credentials, a path/query/fragment)
 * is a configuration bug worth failing loudly on rather than silently mis-linking.
 * Production requires a bare HTTPS origin; a loopback origin is only permitted
 * outside production, so a real deploy can never point at localhost.
 */
export function checkPublicHost(rawValue: string, productionRuntime: boolean): PublicHostCheck {
  const trimmed = rawValue.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { status: "invalid", reason: "not_a_url", value: trimmed };
  }

  const loopback = isLoopbackHostname(parsed.hostname);
  const httpsAllowed = parsed.protocol === "https:";
  const loopbackHttpAllowed = !productionRuntime && loopback && parsed.protocol === "http:";
  if (!httpsAllowed && !loopbackHttpAllowed) {
    return { status: "invalid", reason: "not_https", value: trimmed };
  }
  if (parsed.username || parsed.password) {
    return { status: "invalid", reason: "has_credentials", value: trimmed };
  }
  if (parsed.pathname !== "/" && parsed.pathname !== "") {
    return { status: "invalid", reason: "has_path", value: trimmed };
  }
  if (parsed.search || parsed.hash) {
    return { status: "invalid", reason: "has_query", value: trimmed };
  }
  return { status: "valid", origin: `${parsed.protocol}//${parsed.host}` };
}
