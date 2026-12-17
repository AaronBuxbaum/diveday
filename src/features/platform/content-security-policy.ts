import { BASEMAP_TILE_HOSTS, VECTOR_LABEL_HOSTS } from "@/lib/sites/basemap";
import { ARRIVAL_MAP_PROBES, MAP_REACHABILITY_PROBES } from "@/lib/sites/maps";

/**
 * The app's Content-Security-Policy (ADR 20260824-content-security-policy). A staff session can refund money, export diver data and repoint backups, and shop- and diver-authored text renders everywhere; React's escaping is the first defence, this the second.
 * {@link enforcedPolicy} is sent enforced, with `report-uri`/`report-to`, so a page it breaks logs `security.csp_violation` instead of failing silently.
 * `script-src` keeps `'unsafe-inline'`: a prerendered page emits 22 inline scripts that vary per render, so hashes are impossible, and a nonce needs dynamic rendering, which PPR (`instant = true`, ADR 20260804-instant-navigation) rules out. `experimental.sri` covers only external scripts. Off-origin scripts and `eval` stay blocked; exfiltration is bounded by `connect-src`, `img-src` and `form-action`.
 */

export const CSP_REPORT_PATH = "/api/csp-report";

const REPORT_GROUP = "csp";

/** Nothing that could carry a space, a semicolon or a second host into the header. */
const AWS_REGION = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;

/**
 * Media hosts: the S3 bucket and its CloudFront distribution. A backstop; the storage allowlist is `isManagedStorageUrl` (src/lib/platform/blob-host.ts).
 * A CSP source may wildcard only the leftmost label (`https://*.s3.*.amazonaws.com` is dropped by Chromium), so the regional form comes from the region ({@link mediaRegionalImageHosts}).
 */
const MEDIA_IMAGE_HOSTS = ["https://*.s3.amazonaws.com", "https://*.cloudfront.net"];

/** A custom media domain (`MEDIA_PUBLIC_URL_BASE`, `mediaDomainName` in cdk.json) matches none of the AWS shapes, so the configured origin is read here. Anything but a plain `https://host[:port]` contributes nothing. */
function mediaPublicImageHosts(publicUrlBase: string | null | undefined): string[] {
  const trimmed = publicUrlBase?.trim();
  if (!trimmed) return [];
  let origin: string;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:") return [];
    origin = url.origin;
  } catch {
    return [];
  }
  // Load-bearing, not redundant: WHATWG host parsing allows `;` (`new URL("https://a;b.com").origin` keeps it), which would end this source and start a new directive. Do not delete.
  if (!/^https:\/\/[a-z0-9.\-:[\]]+$/i.test(origin)) return [];
  // The global bucket form is covered by the wildcard; the regional one is not, so it is never skipped here.
  const { hostname } = new URL(origin);
  if (/\.cloudfront\.net$/i.test(hostname)) return [];
  if (/^[^.]+\.s3\.amazonaws\.com$/i.test(hostname)) return [];
  return [origin];
}

/** Anything but a plain AWS region label is a misconfiguration, and must not inject a source or directive. */
function mediaRegionalImageHosts(region: string | null | undefined): string[] {
  if (!region || !AWS_REGION.test(region)) return [];
  return [`https://*.s3.${region}.amazonaws.com`];
}

/** The `/ready` meeting-point map's embed (`src/lib/sites/maps.ts`). */
const MAP_FRAME_HOSTS = ["https://www.openstreetmap.org"];

/** The basemap tiles (ADR 20261019-map-centric-dive-sites, `src/lib/sites/basemap.ts`). */
const MAP_TILE_IMAGE_HOSTS: readonly string[] = BASEMAP_TILE_HOSTS;

/** Each probe URL itself, path and all, so any other path on those origins is still a violation. */
const MAP_PROBE_IMAGE_SOURCES: readonly string[] = [
  ...MAP_REACHABILITY_PROBES,
  ...ARRIVAL_MAP_PROBES,
];

/** `tunnelRoute: "/monitoring"` makes Sentry same-origin, but a misconfigured tunnel must not let this policy kill error reporting silently. */
const SENTRY_INGEST_HOSTS = ["https://*.ingest.sentry.io", "https://*.ingest.us.sentry.io"];

/** Off Vercel the insights SDKs fall back to this CDN; listed so the policy does not depend on the host. */
const VERCEL_INSIGHTS_HOST = "https://va.vercel-scripts.com";

/** Meta's SDK for a shop's WhatsApp signup (ADR 20260802-whatsapp-cloud-api-per-shop), on that one route only: never loadable where a diver pays. */
const META_SIGNUP_SCRIPT_HOST = "https://connect.facebook.net";
const META_SIGNUP_CONNECT_HOSTS = [
  "https://graph.facebook.com",
  "https://www.facebook.com",
  "https://web.facebook.com",
];

/** Stripe for `form-action` only (the browser never calls Stripe): payment and tip forms 303 to Checkout, and browsers disagree on whether `form-action` is re-checked across the redirect. */
const STRIPE_FORM_HOSTS = [
  "https://checkout.stripe.com",
  "https://connect.stripe.com",
  // A Stripe custom domain is a client-side navigation once hydrated.
  "https://billing.stripe.com",
];

/**
 * CloudWatch RUM's data plane and Cognito/STS (`src/app/rum-client.tsx`), per region, since only the leftmost label may be a wildcard. No RUM, no hosts.
 * Two variables because aws-rum-web uses two: the data plane follows `NEXT_PUBLIC_RUM_REGION`, Cognito and STS the identity pool's `<region>:` prefix.
 */
function rumConnectHosts(
  region: string | null | undefined,
  identityPoolId: string | null | undefined,
): string[] {
  const dataPlane =
    region && AWS_REGION.test(region) ? [`https://dataplane.rum.${region}.amazonaws.com`] : [];
  const poolRegion = identityPoolId?.split(":")[0];
  const credentials =
    poolRegion && AWS_REGION.test(poolRegion)
      ? [
          // Identity pool plus guest role selects `BasicAuthentication` (Cognito `GetId`, then STS): two hosts.
          `https://cognito-identity.${poolRegion}.amazonaws.com`,
          `https://sts.${poolRegion}.amazonaws.com`,
        ]
      : [];
  return [...dataPlane, ...credentials];
}

export type CspOptions = {
  /** False only for a shop embedding its calendar (ADR 20260726-schedule-embed); only `frame-ancestors` is dropped. */
  denyFraming: boolean;
  rumRegion?: string | null;
  /** Its `<region>:` prefix decides the Cognito and STS hosts ({@link rumConnectHosts}). */
  rumIdentityPoolId?: string | null;
  /** Decides the regional bucket host; a wildcard cannot stand in for it. */
  mediaRegion?: string | null;
  /** Stops being an AWS hostname under a custom domain ({@link mediaPublicImageHosts}). */
  mediaPublicUrlBase?: string | null;
  /** Only on the WhatsApp settings route ({@link META_SIGNUP_SCRIPT_HOST}). */
  metaSignup?: boolean;
  /** Esri's vector labels ({@link VECTOR_LABEL_HOSTS}) only when `NEXT_PUBLIC_ARCGIS_API_KEY` is set. */
  vectorLabels?: boolean;
  /** React's dev stack reconstruction and E2E harnesses use `eval`. Never true in production. */
  development?: boolean;
};

function serialize(directives: (readonly [string, readonly string[]] | [string])[]): string {
  return directives
    .map((entry) => (entry.length === 1 ? entry[0] : `${entry[0]} ${entry[1].join(" ")}`))
    .join("; ");
}

const GOOGLE_FONTS_STYLESHEET_HOST = "https://fonts.googleapis.com";
const GOOGLE_FONTS_FILE_HOST = "https://fonts.gstatic.com";

/** Reports deliberately: a blocked load must produce a `security.csp_violation` line. */
export function enforcedPolicy(options: CspOptions): string {
  const scriptSrc = [
    "'self'",
    "'unsafe-inline'",
    VERCEL_INSIGHTS_HOST,
    ...(options.metaSignup ? [META_SIGNUP_SCRIPT_HOST] : []),
    ...(options.development ? ["'unsafe-eval'"] : []),
  ];
  return serialize([
    ["default-src", ["'self'"]],
    // See the module docblock: inline and per-render, so no hash or nonce.
    ["script-src", scriptSrc],
    // Next inlines critical CSS and the app sets `style=` custom properties. A shop's headline face loads from Google Fonts (ADR 20260901-diveday-reimagined).
    ["style-src", ["'self'", "'unsafe-inline'", GOOGLE_FONTS_STYLESHEET_HOST]],
    // `data:` for `next/image` placeholders, `blob:` for the offline manifest's photos.
    [
      "img-src",
      [
        "'self'",
        "data:",
        "blob:",
        ...MEDIA_IMAGE_HOSTS,
        ...mediaRegionalImageHosts(options.mediaRegion),
        ...mediaPublicImageHosts(options.mediaPublicUrlBase),
        // `MAP_REACHABILITY_PROBES` (src/lib/sites/maps.ts).
        ...MAP_PROBE_IMAGE_SOURCES,
        ...MAP_TILE_IMAGE_HOSTS,
      ],
    ],
    ["font-src", ["'self'", GOOGLE_FONTS_FILE_HOST]],
    [
      "connect-src",
      [
        "'self'",
        VERCEL_INSIGHTS_HOST,
        ...SENTRY_INGEST_HOSTS,
        ...rumConnectHosts(options.rumRegion, options.rumIdentityPoolId),
        ...(options.metaSignup ? META_SIGNUP_CONNECT_HOSTS : []),
        ...(options.vectorLabels ? VECTOR_LABEL_HOSTS : []),
      ],
    ],
    // `'self'` for the embed generator's preview; `frame-src` does not fall back to `default-src` once set.
    [
      "frame-src",
      ["'self'", ...MAP_FRAME_HOSTS, ...(options.metaSignup ? META_SIGNUP_CONNECT_HOSTS : [])],
    ],
    ["worker-src", ["'self'", "blob:"]],
    ["manifest-src", ["'self'"]],
    ["media-src", ["'self'", "blob:"]],
    ["object-src", ["'none'"]],
    // A `<base>` injection repoints every relative script URL.
    ["base-uri", ["'self'"]],
    // Server Actions on this origin; Stripe for the 303 after one.
    ["form-action", ["'self'", ...STRIPE_FORM_HOSTS]],
    ...(options.denyFraming ? ([["frame-ancestors", ["'none'"]]] as const) : []),
    ["report-uri", [CSP_REPORT_PATH]],
    ["report-to", [REPORT_GROUP]],
  ]);
}

/** `report-uri` is deprecated but Safari's only mechanism, so both are sent. */
export function reportingEndpointsHeader(): string {
  return `${REPORT_GROUP}="${CSP_REPORT_PATH}"`;
}
