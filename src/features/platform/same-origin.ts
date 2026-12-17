import { publicAppUrl } from "@/lib/messages/notifications";

/**
 * For route handlers, which get no Next origin check, and page renders that read sensitive data. Defense in depth behind SameSite=Lax.
 * Own origin is `x-forwarded-host`, then `host`, or `publicAppUrl`, so a proxy rewriting `Host` does not refuse the app.
 */
export function isCrossSiteHeaders(headers: HeaderReader): boolean {
  const host = headers.get("x-forwarded-host") ?? headers.get("host");
  return crossSite(
    headers,
    (origin) => (host !== null && hostOf(origin) === host) || isPublicOrigin(origin),
  );
}

type HeaderReader = { get(name: string): string | null };

/** Refused: `Sec-Fetch-Site: cross-site`; a foreign `Origin` (opaque `null` included); `same-site` without proof it came from the app; with no fetch metadata, a foreign `Referer`. `none` and a bare request with no `Origin` carry no victim's cookie and pass. */
function crossSite(headers: HeaderReader, isOwn: (origin: string) => boolean): boolean {
  const site = headers.get("sec-fetch-site");
  if (site === "cross-site") return true;
  const origin = headers.get("origin");
  if (origin !== null) return !isOwn(origin);
  if (site === "same-origin" || site === "none") return false;
  const referer = headers.get("referer");
  const fromElsewhere = referer !== null && !isOwn(originOf(referer));
  if (site === "same-site") return referer === null || fromElsewhere;
  return fromElsewhere;
}

function isPublicOrigin(origin: string): boolean {
  const configured = publicAppUrl();
  return configured !== null && origin === configured;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "null";
  }
}

function hostOf(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}
