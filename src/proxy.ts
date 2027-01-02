import { getSessionCookie } from "better-auth/cookies";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import {
  BUDDY_COOKIE,
  BUDDY_COOKIE_MAX_AGE,
  BUDDY_COOKIE_PATH,
  buddyReferralFromSearchParams,
  encodeBuddyCookie,
} from "@/features/bookings/buddy-links";
import {
  type CspOptions,
  enforcedPolicy,
  reportingEndpointsHeader,
} from "@/features/platform/content-security-policy";
import { classifyDatabaseFailure } from "@/features/platform/db-failure";
import { rememberedPublicRouteLookup } from "@/features/public-site/public-route-existence";
import {
  type PublicRouteQuery,
  type PublicRouteShape,
  publicRouteShape,
} from "@/features/public-site/public-route-shape";
import {
  COURSE_PREVIEW_PARAM,
  coursePreviewIsValid,
} from "@/features/training/course-preview-gate";
import { ADDRESS_LOCALE_HEADER, addressLocale, languageCopyPath } from "@/i18n/address-locale";
import { LOCALE_COOKIE } from "@/i18n/locale-cookie";
import { readerLocale } from "@/i18n/negotiate";
import { isStaff } from "@/lib/accounts/authz";
import { readSessionCookieCache } from "@/lib/accounts/session-cookie-cache";
import { SHOP_DOOR_COOKIE, SHOP_DOOR_COOKIE_MAX_AGE } from "@/lib/accounts/shop-door-cookie";
import { readEnv } from "@/lib/platform/env";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";
import { log } from "@/lib/platform/log";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import {
  EMBED_BRAND_HEADER,
  EMBED_FONT_HEADER,
  EMBED_LOCALE_HEADER,
  EMBED_REQUEST_HEADER,
  isEmbedRoute,
  isUnknownEmbedWidgetRoute,
  parseEmbedBrandParam,
  parseEmbedFontParam,
  REFUSED_SHOP_SLUG_HEADER,
  REQUEST_PATH_HEADER,
} from "@/lib/public-site/embed-routes";
import { shopSlugFromPublicPath } from "@/lib/public-site/public-routes";
import {
  encodeReferralCookie,
  partnerFromSearchParams,
  REFERRAL_COOKIE,
  REFERRAL_COOKIE_MAX_AGE,
  REFERRAL_COOKIE_PATH,
} from "@/lib/public-site/referrals";
import { arcgisApiKey } from "@/lib/sites/basemap";
import { MINUTE_MS, nowMs } from "@/lib/time/clock";

const STAFF_PREFIX = "/shop";

/** The staff-shaped address of `/offline-manifest`, which needs no shop or session to open offline. */
const STAFF_SHAPED_OFFLINE_MANIFEST_PATH = /^\/shop\/[^/]+\/offline-manifest\/?$/;

/**
 * Route protection at the edge, for redirect convenience only: server code
 * re-checks via requireStaffSession() (ADR 20260824-migrate-staff-auth-to-better-auth). Why, at length:
 * `docs/engineering/code-notes/proxy.md`, "authGateResponse".
 */
async function authGateResponse(req: NextRequest): Promise<Response | undefined> {
  const { pathname } = req.nextUrl;
  // Before staff auth: signed-out staffers belong there too, and the slug is
  // not read, so the hop says nothing about which shops exist.
  if (STAFF_SHAPED_OFFLINE_MANIFEST_PATH.test(pathname)) {
    const url = new URL(req.nextUrl);
    url.pathname = "/offline-manifest";
    return NextResponse.redirect(url, 308);
  }
  const hasSession = getSessionCookie(req) !== null;
  // The same reader as the server-side session read, so the two cannot disagree.
  const session = hasSession ? await readSessionCookieCache(req) : null;
  const roles = session?.roles;
  const shopSlug = session?.shopSlug;

  if ((pathname === STAFF_PREFIX || pathname === `${STAFF_PREFIX}/`) && roles && isStaff(roles)) {
    if (shopSlug) return NextResponse.redirect(new URL(`/shop/${shopSlug}`, req.nextUrl));
  }
  // Skipped for `?session=ended`, which `requireStaffSession()` sets after a
  // live check found the session stale: the cookie cache may still say staff,
  // and bouncing back would loop between the two layers.
  if (
    pathname === "/sign-in" &&
    roles &&
    isStaff(roles) &&
    shopSlug &&
    req.nextUrl.searchParams.get("session") !== "ended"
  ) {
    return NextResponse.redirect(new URL(`/shop/${shopSlug}`, req.nextUrl));
  }
  if (pathname === STAFF_PREFIX || pathname.startsWith(`${STAFF_PREFIX}/`)) {
    if (!hasSession) {
      // Sign-in reads `callbackUrl` (`shopSlugFromStaffUrl`) to offer a diver
      // on a dead staff link the shop's public schedule instead.
      const signIn = new URL("/sign-in", req.nextUrl);
      signIn.searchParams.set("callbackUrl", pathname);
      return NextResponse.redirect(signIn);
    }
    if (roles && !isStaff(roles)) return NextResponse.redirect(new URL("/", req.nextUrl));
  }
  return undefined;
}

/** Build the complete upstream header set passed to NextResponse.next/rewrite. */
function requestHeaders(req: NextRequest, overrides: Record<string, string>): Headers {
  const nextHeaders = new Headers(req.headers);
  for (const [name, value] of Object.entries(overrides)) nextHeaders.set(name, value);
  return nextHeaders;
}

/** `/shop/<slug>/settings/whatsapp`, the one route that loads Meta's SDK. */
const WHATSAPP_SETTINGS_PATH = /^\/shop\/[^/]+\/settings\/whatsapp(\/|$)/;

/**
 * **The buddy seat**: remember which diver's recap
 * link this visitor arrived on, under the same guards as
 * `rememberPartnerReferral`. The id is signed, because it names a booking.
 */
function rememberBuddyReferral(req: NextRequest, res: Response): void {
  if (!(res instanceof NextResponse)) return;
  const shopSlug = shopSlugFromPublicPath(req.nextUrl.pathname);
  if (!shopSlug) return;
  if (req.headers.get("sec-fetch-dest") !== "document") return;
  if (req.headers.get("sec-fetch-mode") !== "navigate") return;
  const referralId = buddyReferralFromSearchParams(req.nextUrl.searchParams);
  if (!referralId) return;
  res.cookies.set(BUDDY_COOKIE, encodeBuddyCookie(shopSlug, referralId), {
    httpOnly: true,
    sameSite: "lax",
    secure: runtimeMode().secureSessionCookies,
    path: BUDDY_COOKIE_PATH,
    maxAge: BUDDY_COOKIE_MAX_AGE,
  });
  res.headers.set("Cache-Control", "private, no-store");
}

/**
 * Remember which partner sent this visitor, at the edge, because a Server
 * Component cannot set a cookie and `document.cookie` would be the diver's to
 * steer.
 *
 * - **Only on a top-level navigation** (`Sec-Fetch-*`): a cross-site `<img>`
 *   must not plant an attribution a shop pays commission on.
 * - **The shop is in the value**, since one cookie covers all of `/s/`.
 * - **`private, no-store`**, so a cache that strips `utm_*` cannot replay it.
 */
function rememberPartnerReferral(req: NextRequest, res: Response): void {
  if (!(res instanceof NextResponse)) return;
  const shopSlug = shopSlugFromPublicPath(req.nextUrl.pathname);
  if (!shopSlug) return;
  if (req.headers.get("sec-fetch-dest") !== "document") return;
  if (req.headers.get("sec-fetch-mode") !== "navigate") return;
  const partner = partnerFromSearchParams(req.nextUrl.searchParams);
  if (!partner) return;
  res.cookies.set(REFERRAL_COOKIE, encodeReferralCookie(shopSlug, partner), {
    httpOnly: true,
    sameSite: "lax",
    secure: runtimeMode().secureSessionCookies,
    path: REFERRAL_COOKIE_PATH,
    maxAge: REFERRAL_COOKIE_MAX_AGE,
  });
  res.headers.set("Cache-Control", "private, no-store");
}

function keepAddressLanguageForThisVisit(req: NextRequest, res: Response): void {
  if (!(res instanceof NextResponse)) return;
  const locale = addressLocale(req.nextUrl.pathname, req.nextUrl.searchParams);
  if (!locale || req.cookies.has(LOCALE_COOKIE)) return;
  if (req.headers.get("sec-fetch-dest") !== "document") return;
  if (req.headers.get("sec-fetch-mode") !== "navigate") return;
  res.cookies.set(LOCALE_COOKIE, locale, {
    httpOnly: false,
    sameSite: "lax",
    secure: runtimeMode().secureCookies,
    path: "/",
  });
  res.headers.set("Cache-Control", "private, no-store");
}

function languageCopy(req: NextRequest): URL | null {
  const { pathname, searchParams } = req.nextUrl;
  const locale = readerLocale({
    picked: req.cookies.get(LOCALE_COOKIE)?.value,
    address: addressLocale(pathname, searchParams),
    acceptLanguage: req.headers.get("accept-language"),
  });
  const copy = languageCopyPath(pathname, locale);
  if (!copy) return null;
  const url = new URL(req.nextUrl);
  url.pathname = copy;
  return url;
}

// For pages built ahead to read; a cold session cache says nothing either way (ADR 20270102-marketing-pages-built-per-language).
async function keepShopDoor(req: NextRequest, res: Response): Promise<void> {
  if (!(res instanceof NextResponse)) return;
  const kept = req.cookies.get(SHOP_DOOR_COOKIE)?.value;
  if (getSessionCookie(req) === null) {
    if (kept !== undefined) res.cookies.delete(SHOP_DOOR_COOKIE);
    return;
  }
  const session = await readSessionCookieCache(req);
  if (!session || !isStaff(session.roles) || session.shopSlug === kept) return;
  res.cookies.set(SHOP_DOOR_COOKIE, session.shopSlug, {
    httpOnly: false,
    sameSite: "lax",
    secure: runtimeMode().secureSessionCookies,
    path: "/",
    maxAge: SHOP_DOOR_COOKIE_MAX_AGE,
  });
  res.headers.set("Cache-Control", "private, no-store");
}

/**
 * **A booking confirmation is never a shared cache's**: the `?booking=` page
 * renders a bearer link into its HTML. Keyed on the parameter, so a dead token
 * is not cached either.
 */
function keepBookingConfirmationPrivate(req: NextRequest, res: Response): void {
  if (!shopSlugFromPublicPath(req.nextUrl.pathname)) return;
  if (!req.nextUrl.searchParams.has("booking")) return;
  res.headers.set("Cache-Control", "private, no-store");
}

/**
 * Next's `UNDERSCORE_NOT_FOUND_ROUTE`, written out rather than deep-imported.
 * Next sets the 404 status before rendering it, so streaming cannot change it.
 */
const NOT_FOUND_ROUTE = "/_not-found";

/** One refused-statement line per failure kind, per instance, per minute. */
const REFUSED_QUERY_REPORT_INTERVAL_MS = MINUTE_MS;

/** Distinct `shape:code` buckets before the rest share one: a flood writes into this map. */
const REFUSED_QUERY_KIND_LIMIT = 16;

/** Where pairs past the limit are counted, so the map cannot be grown. */
const REFUSED_QUERY_OVERFLOW = "overflow";

/** Module state, so the bound is per instance and dies with the instance. */
const refusedQueries = new Map<string, { lastReportedAt: number; swallowed: number }>();

/**
 * The refused-statement line, bounded — the damper shape `reportStoreFailure`
 * in `src/lib/platform/rate-limit.ts` already uses.
 *
 * Why, at length: `docs/engineering/code-notes/proxy.md`, "reportRefusedQuery".
 */
function reportRefusedQuery(shape: PublicRouteShape["kind"], code: string, now: number): void {
  try {
    const kind = `${shape}:${code}`;
    const key =
      refusedQueries.has(kind) || refusedQueries.size < REFUSED_QUERY_KIND_LIMIT
        ? kind
        : REFUSED_QUERY_OVERFLOW;
    let bucket = refusedQueries.get(key);
    if (!bucket) {
      bucket = { lastReportedAt: Number.NEGATIVE_INFINITY, swallowed: 0 };
      refusedQueries.set(key, bucket);
    }
    bucket.swallowed += 1;
    const sinceLastReport = now - bucket.lastReportedAt;
    // A `now` that moved backwards reports rather than suppressing.
    if (sinceLastReport >= 0 && sinceLastReport < REFUSED_QUERY_REPORT_INTERVAL_MS) return;
    const swallowed = bucket.swallowed;
    bucket.swallowed = 0;
    bucket.lastReportedAt = now;
    log("public_route.existence_query_refused", "warn", { shape, code, swallowed });
  } catch {
    // Observability failing must never become the outage fail-open prevents.
  }
}

/**
 * **A public URL that names nothing is refused here, above the streaming
 * boundary** (ADR 20260912-the-public-namespace-refuses-at-the-edge).
 *
 * Why, at length: `docs/engineering/code-notes/proxy.md`, "refusedPublicRoute".
 */
async function refusedPublicRoute(
  req: NextRequest,
  pathname: string,
): Promise<{ liveShopSlug: string | null } | null> {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  const shape = publicRouteShape(pathname);
  if (!shape) return null;
  // A closed list this repository holds needs no database, so a crawler
  // cannot make a cold instance open one; DiveDay's own pages get no shop frame.
  if (shape.kind === "absent") return { liveShopSlug: null };
  // **The `try` holds the database read and nothing else.** Its `catch` fails
  // open, a decision about Postgres outages; a throw from any judgement made
  // after it must be a 500, never a silent admission.
  let lookup: Awaited<ReturnType<typeof rememberedPublicRouteLookup>>;
  try {
    lookup = await rememberedPublicRouteLookup(shape, getDb);
  } catch (error) {
    return databaseUnavailable(error, shape);
  }
  {
    const { exists, shopExists, hidden } = lookup;
    // **A hidden course 404s here**, or its status line would tell a guessed
    // draft slug from a missing one. The editor's preview parameter (one HMAC,
    // no session) lets it through; the page still runs `isLiveShopStaff`, so
    // the parameter is not an authorisation.
    if (exists && hidden && shape.kind === "course") {
      const token = req.nextUrl.searchParams.get(COURSE_PREVIEW_PARAM);
      if (coursePreviewIsValid(token, shape.shopSlug, shape.courseSlug)) return null;
      return { liveShopSlug: shape.shopSlug };
    }
    if (exists) return null;
    // Framed by the slug `shape` resolved, never a second parse of the path,
    // so a live shop's 404 is its own.
    return { liveShopSlug: shopExists ? shape.shopSlug : null };
  }
}

/**
 * The refusal check's outage path: fail open. A statement Postgres refuses
 * over a caller's bytes (SQLSTATE class 22, `classifyDatabaseFailure`) is
 * damped; anything else is ours and alarms (`DatabaseUnavailable`).
 */
function databaseUnavailable(error: unknown, shape: PublicRouteQuery): null {
  // Never the caught message or the pathname: Drizzle's message carries the
  // caller's own string. Both codes stay literals at their `log(` call, which
  // `infra/lib/observability.test.ts` reads off the source.
  const failure = classifyDatabaseFailure(error);
  if (failure.alarming)
    log("public_route.existence_unavailable", "error", { shape: shape.kind, code: failure.code });
  else reportRefusedQuery(shape.kind, failure.code, nowMs());
  return null;
}

export async function proxy(req: NextRequest, _ctx: unknown): Promise<Response | undefined> {
  const publicPath = req.nextUrl.pathname;
  // A 404 here, because the static shell would already answer 200; with a
  // body, because Chromium treats a bodiless error as a failed navigation.
  if (isUnknownEmbedWidgetRoute(publicPath)) {
    return new NextResponse("Not found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  // A refused public route is rewritten to `/_not-found`, so a diver on a dead
  // link still gets a shop-framed page with every header below.
  //
  // **The proxy may run twice**: a server started on `127.0.0.1` (every e2e
  // server) proxies a rewrite back to itself, and the second pass sees
  // `/_not-found`. So that pass carries the first pass's path and refused-shop
  // headers rather than re-deriving them. Why, at length:
  // `docs/engineering/code-notes/proxy.md`, "Refusal headers".
  const isRefusalRender = req.nextUrl.pathname === NOT_FOUND_ROUTE;
  const refused = isRefusalRender ? null : await refusedPublicRoute(req, publicPath);
  // A frame is decided by the path alone; no query parameter grants it.
  const isEmbedRequest = isEmbedRoute(publicPath);
  // The host page's brand, font and language: only on an embed request, so the
  // storefront itself cannot be recoloured by URL.
  const embedBrand = isEmbedRequest
    ? parseEmbedBrandParam(req.nextUrl.searchParams.get("brand"))
    : null;
  const embedFont = isEmbedRequest
    ? parseEmbedFontParam(req.nextUrl.searchParams.get("font"))
    : null;
  const embedLocale = isEmbedRequest ? (req.nextUrl.searchParams.get("lang") ?? "") : "";

  // **Nothing here writes a session cookie**; the only cookies set are the
  // referrals, the language and the shop a signed-in staffer's own door leads to.
  const forwardedHeaders = requestHeaders(req, {
    [EMBED_REQUEST_HEADER]: isEmbedRequest ? "1" : "",
    [EMBED_BRAND_HEADER]: embedBrand ?? "",
    [EMBED_FONT_HEADER]: embedFont ?? "",
    [EMBED_LOCALE_HEADER]: embedLocale,
    [ADDRESS_LOCALE_HEADER]: addressLocale(publicPath, req.nextUrl.searchParams) ?? "",
    [REQUEST_PATH_HEADER]: isRefusalRender
      ? (req.headers.get(REQUEST_PATH_HEADER) ?? req.nextUrl.pathname)
      : publicPath,
    [REFUSED_SHOP_SLUG_HEADER]: isRefusalRender
      ? (req.headers.get(REFUSED_SHOP_SLUG_HEADER) ?? "")
      : (refused?.liveShopSlug ?? ""),
  });
  const authResponse = refused ? undefined : await authGateResponse(req);

  const request = { headers: forwardedHeaders };
  const rewrittenTo = refused ? new URL(NOT_FOUND_ROUTE, req.nextUrl) : languageCopy(req);
  const res =
    authResponse ??
    (rewrittenTo ? NextResponse.rewrite(rewrittenTo, { request }) : NextResponse.next({ request }));
  // **A refusal is never cached**: a slug probed before the shop or course
  // goes live would go on answering 404. Stamped before the referral cookies
  // so their stronger `private, no-store` wins.
  if (refused || isRefusalRender) res.headers.set("Cache-Control", "no-store");
  keepAddressLanguageForThisVisit(req, res);
  await keepShopDoor(req, res);
  rememberPartnerReferral(req, res);
  rememberBuddyReferral(req, res);
  keepBookingConfirmationPrivate(req, res);
  // Deny framing except on an embed request (ADR 20260726-schedule-embed).
  if (!isEmbedRequest) {
    res.headers.set("X-Frame-Options", "DENY");
  }
  // Stamped here rather than in `next.config.ts` because it varies per request.
  const cspOptions: CspOptions = {
    denyFraming: !isEmbedRequest,
    // `|| null` so whitespace collapses the way `blob-host.ts` trims the same variables.
    rumRegion: inlinedEnvironment.NEXT_PUBLIC_RUM_REGION?.trim() || null,
    // The Cognito and STS hosts come from this id's `<region>:` prefix, as aws-rum-web does.
    rumIdentityPoolId: inlinedEnvironment.NEXT_PUBLIC_RUM_IDENTITY_POOL_ID?.trim() || null,
    // A CSP source may wildcard only the leftmost label of a regional bucket host.
    mediaRegion: readEnv("MEDIA_AWS_REGION")?.trim() || null,
    // Read, not pattern-matched: the distribution may answer on DiveDay's own domain.
    mediaPublicUrlBase: readEnv("MEDIA_PUBLIC_URL_BASE")?.trim() || null,
    // Meta's SDK hosts, granted on the one page that loads it.
    metaSignup: WHATSAPP_SETTINGS_PATH.test(req.nextUrl.pathname),
    vectorLabels: Boolean(arcgisApiKey()),
    development: inlinedEnvironment.NODE_ENV === "development" || runtimeMode().e2eHarness,
  };
  res.headers.set("Content-Security-Policy", enforcedPolicy(cspOptions));
  res.headers.set("Reporting-Endpoints", reportingEndpointsHeader());
  return res;
}

/**
 * **Only files really on disk skip the proxy**, plus the Sentry tunnel
 * `/monitoring`. Named by folder, not by extension, so `/s/<shop>/trips/x.jpg`
 * still reaches `publicRouteShape`; `src/app/edge-refusal-coverage.test.ts`
 * keeps the list honest. Next reads this statically: it stays a literal.
 */
export const config = {
  matcher: [
    "/((?!api|monitoring$|_next/static|_next/image|favicon\\.ico$|icon\\.png$|apple-icon\\.png$|icon-192\\.png$|icon-512\\.png$|icon-maskable-512\\.png$|dive-sites/|marine-life/|demo-shop/|badges/).*)",
  ],
};
