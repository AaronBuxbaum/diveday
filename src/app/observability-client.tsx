"use client";

import dynamic from "next/dynamic";
import { useAfterIdle } from "@/components/use-after-idle";
import { useWindowEvent } from "@/components/use-window-event";
import { isRecord } from "@/lib/platform/unknown-value";
import { SiteVisits } from "./site-visits-client";
import { WebVitals } from "./web-vitals-client";

/** The single browser-to-vitals seam for client mutation timing. */
function MutationDurations() {
  useWindowEvent("diveday:mutation-settled", (event) => {
    const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
    if (
      !isRecord(detail) ||
      typeof detail.action !== "string" ||
      !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(detail.action) ||
      typeof detail.durationMs !== "number" ||
      !Number.isFinite(detail.durationMs) ||
      detail.durationMs < 0 ||
      detail.durationMs > 600_000 ||
      typeof navigator.sendBeacon !== "function"
    ) {
      return;
    }
    const body = JSON.stringify({
      mutations: [{ action: detail.action, durationMs: detail.durationMs }],
    });
    navigator.sendBeacon("/api/vitals", new Blob([body], { type: "application/json" }));
  });

  return null;
}

// Never in the first-load graph, and never before the idle gate below.
const CloudWatchRum = dynamic(() => import("./rum-client").then((mod) => mod.CloudWatchRum), {
  ssr: false,
});

/**
 * Single mount point for every telemetry client so the capability-route
 * redaction (CR-001) can't be bypassed by adding a raw RUM client elsewhere.
 *
 * That "elsewhere" covers **anything that reports a URL**, not only what
 * this file happens to mount — the list below is what exists today, not
 * the boundary. It explicitly includes advertising and conversion tags (Google
 * Ads `gtag.js`, the Meta pixel, LinkedIn Insight, Bing UET), whose documented
 * installation is a `<script>` in the document head and which send
 * `page_location` on every pageview by default. This app has pages where the
 * URL *is* the credential, several of them attached to signed waivers and
 * medical answers, so a tag installed the way its own setup guide describes
 * would exfiltrate live capability URLs on every visit. There is no such tag in
 * the tree and none planned; the rule, and what to do if one is ever wanted,
 * are in docs/engineering/capability-telemetry-runbook.md.
 *
 * Nothing mounts until the browser is idle after hydration: a diver on a
 * slow hotel-wifi or 3G connection gets the
 * booking form's own scripts and data first, with telemetry arriving a beat
 * later rather than racing it for bandwidth on first load.
 *
 * `<WebVitals />` is the exception to the dynamic-import treatment, and
 * deliberately so: it is Next's own `useReportWebVitals` hook over the
 * `web-vitals` code the framework already ships, so there is no third-party
 * bundle to defer — and it has to observe the load it is measuring rather than
 * arriving after it (ADR 20260806-cloudwatch-rum-and-vitals).
 */
export function Observability() {
  const ready = useAfterIdle(200);

  return (
    <>
      <WebVitals />
      <MutationDurations />
      {ready ? (
        <>
          <CloudWatchRum />
          <SiteVisits />
        </>
      ) : null}
    </>
  );
}
