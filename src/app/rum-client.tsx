"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { redactCapabilityUrl } from "@/lib/platform/capability-urls";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";

/**
 * Amazon CloudWatch RUM — the session, geography, and device half of DiveDay's
 * real-user monitoring (ADR 20260806-cloudwatch-rum-and-vitals).
 *
 * The vitals beacon beside this one produces the *numbers* (p75 LCP/INP/CLS as
 * CloudWatch metrics, with alarms). RUM produces the *context* those numbers
 * sit in — which pages, which countries, which browsers, and how a session
 * moved between them — none of which a metric can answer.
 *
 * Three deliberate narrowings, each of which trades a RUM feature for a
 * property this app already promises:
 *
 * 1. **`telemetries: ["performance"]` only.** RUM's `errors` telemetry would
 *    duplicate Sentry, which has better stack traces and release attribution;
 *    its `http` telemetry records request URLs, and this app's fetches include
 *    bearer-capability paths. Neither is worth what it would carry.
 * 2. **`disableAutoPageView: true`.** RUM's own page-view recorder reads
 *    `location.pathname` verbatim, which on `/waivers/<token>` is a replayable
 *    credential leaving for a third system. Page views are recorded here
 *    instead, through the same `redactCapabilityUrl` Analytics, Speed Insights
 *    and Sentry all use (docs/engineering/capability-telemetry-runbook.md).
 * 3. **`allowCookies: false`.** RUM's cookies exist to stitch a session across
 *    page loads. Without them a session is one page load, which is less useful
 *    and asks nothing of a diver's consent — the right side of that trade for
 *    a product whose visitors are mid-booking.
 */

type RumConfig = {
  applicationId: string;
  identityPoolId: string;
  guestRoleArn: string;
  region: string;
  sessionSampleRate: number;
};

/**
 * All five values are `NEXT_PUBLIC_` because the browser is the only thing that
 * uses them, and none is a secret: the identity pool grants exactly
 * `rum:PutRumEvents` on one app monitor and nothing else (infra-stack.ts §13).
 * Unset — every local run, the e2e fleet, a fork — returns null and no SDK is
 * ever fetched. Trimmed exactly as `src/proxy.ts` trims them for the
 * Content-Security-Policy, so the hosts the SDK calls and the hosts the policy
 * admits are computed from the same strings.
 */
/** A tenth of sessions; the stack's app monitor declares the same (infra-stack.ts S13). */
const DEFAULT_SAMPLE_RATE = 0.1;

export function rumConfig(): RumConfig | null {
  const applicationId = inlinedEnvironment.NEXT_PUBLIC_RUM_APP_MONITOR_ID?.trim();
  const identityPoolId = inlinedEnvironment.NEXT_PUBLIC_RUM_IDENTITY_POOL_ID?.trim();
  const guestRoleArn = inlinedEnvironment.NEXT_PUBLIC_RUM_GUEST_ROLE_ARN?.trim();
  const region = inlinedEnvironment.NEXT_PUBLIC_RUM_REGION?.trim();
  if (!applicationId || !identityPoolId || !guestRoleArn || !region) return null;
  const raw = inlinedEnvironment.NEXT_PUBLIC_RUM_SAMPLE_RATE?.trim();
  const rate = raw ? Number(raw) : DEFAULT_SAMPLE_RATE;
  return {
    applicationId,
    identityPoolId,
    guestRoleArn,
    region,
    // A misconfigured rate must never mean "record everything at full price";
    // anything unparseable or out of range falls back to the documented default.
    sessionSampleRate: Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : DEFAULT_SAMPLE_RATE,
  };
}

/**
 * Crawlers, headless browsers and audit tools are not divers: their sessions
 * would skew the geography and device numbers RUM exists to show, and
 * Googlebot cannot reach Cognito at all, so every visit would only fail. They
 * never start the SDK, so no identity call and no data leaves for them.
 */
const AUTOMATED_UA =
  /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|chrome-lighthouse|gtmetrix|pingdom|facebookexternalhit|preview|monitor|uptime|curl|wget|python-requests|phantomjs/i;

export function looksAutomated(nav: Pick<Navigator, "userAgent" | "webdriver">): boolean {
  return nav.webdriver === true || AUTOMATED_UA.test(nav.userAgent ?? "");
}

const SAMPLED_KEY = "diveday:rum-sampled";

/**
 * One draw per browser session, made before the SDK is fetched so the nine
 * sessions in ten that record nothing never download it. The draw lives in
 * sessionStorage; where storage is unavailable each page load draws again,
 * which keeps the rate and costs nothing.
 */
export function sessionSampled(rate: number, random: () => number = Math.random): boolean {
  try {
    const stored = window.sessionStorage.getItem(SAMPLED_KEY);
    if (stored === "1" || stored === "0") return stored === "1";
    const sampled = random() < rate;
    window.sessionStorage.setItem(SAMPLED_KEY, sampled ? "1" : "0");
    return sampled;
  } catch {
    return random() < rate;
  }
}

type PageViewRecorder = { recordPageView: (pageId: string) => void };

export function CloudWatchRum() {
  // `usePathname` rather than `useSearchParams`: the latter opts a route out of
  // static prerendering unless it sits under its own Suspense boundary, and
  // this component is mounted in the root layout — it would cost every route in
  // the app its static shell (ADR 20260804-instant-navigation). The query
  // string is read off `window.location` inside the effect instead, which is
  // client-only by construction and needs no hook.
  const pathname = usePathname();
  const client = useRef<PageViewRecorder | null>(null);

  useEffect(() => {
    const config = rumConfig();
    if (!config || looksAutomated(navigator) || !sessionSampled(config.sessionSampleRate)) return;
    let cancelled = false;

    void (async () => {
      try {
        const { AwsRum } = await import("aws-rum-web");
        if (cancelled) return;
        client.current = new AwsRum(config.applicationId, "1.0.0", config.region, {
          identityPoolId: config.identityPoolId,
          guestRoleArn: config.guestRoleArn,
          // Sampling was decided above, before the download.
          sessionSampleRate: 1,
          telemetries: ["performance"],
          allowCookies: false,
          enableXRay: false,
          disableAutoPageView: true,
          // No `endpoint` here, deliberately: the region argument above is
          // what picks the data plane. aws-rum-web@3.2.0 passed its whole
          // default config down as the caller's own, and that default carries
          // a hardcoded `us-west-2` endpoint — so the library's
          // "substitute the region unless the caller named an endpoint" branch
          // saw an endpoint it had supplied itself and never ran
          // (aws-observability/aws-rum-web#881). Every request outside
          // us-west-2 was signed for its real region and posted to us-west-2,
          // and the data plane refused it: "Credential should be scoped to a
          // valid region." 3.2.1 merges only `signing` and `telemetries`, so
          // the branch fires and this line is no longer needed;
          // `rum-client.test.tsx` pins that the endpoint follows the region.
        });
        // The effect below already ran, against a client that did not exist
        // yet, so the entry page view is recorded here or not at all.
        client.current.recordPageView(
          redactCapabilityUrl(`${window.location.pathname}${window.location.search}`),
        );
      } catch {
        // A blocked SDK fetch, a refused Cognito exchange, an ad blocker: none
        // of it is the page's problem. Telemetry never breaks a booking.
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  // Recorded on every navigation, soft or hard, and always through the
  // redaction — this is the only place a URL reaches RUM.
  useEffect(() => {
    const pageId = redactCapabilityUrl(`${pathname}${window.location.search}`);
    try {
      client.current?.recordPageView(pageId);
    } catch {
      // Same reasoning as above.
    }
  }, [pathname]);

  return null;
}
