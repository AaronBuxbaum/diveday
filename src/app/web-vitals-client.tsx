"use client";

import { useReportWebVitals } from "next/web-vitals";
import { useEffect, useRef } from "react";
import { redactCapabilityUrl } from "@/lib/platform/capability-urls";
import { WEB_VITAL_NAMES, type WebVitalName } from "@/lib/platform/observability/web-vitals";

/**
 * Reports Core Web Vitals to `/api/vitals` — the browser half of DiveDay's Speed Insights
 * equivalent (ADR 20260806-cloudwatch-rum-and-vitals). Acceptance is browser queueing, not evidence
 * of server delivery.
 */

export function WebVitals() {
  const values = useRef(new Map<WebVitalName, { id: string; value: number }>());
  const accepted = useRef(new Map<WebVitalName, { id: string; value: number }>());
  const route = useRef<string | null>(null);
  const navigationType = useRef<string | undefined>(undefined);

  useReportWebVitals((metric) => {
    const name = WEB_VITAL_NAMES.find((known) => known === metric.name);
    if (!name) return;
    // Last value wins: the browser re-reports INP and CLS as a visit degrades,
    // and the final figure is the one that describes the visit.
    const previous = accepted.current.get(name);
    if (previous && previous.id === metric.id && previous.value === metric.value) {
      values.current.delete(name);
    } else {
      values.current.set(name, { id: metric.id, value: metric.value });
    }
    navigationType.current = metric.navigationType;
    if (route.current === null) {
      route.current = redactCapabilityUrl(`${window.location.pathname}${window.location.search}`);
    }
  });

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    const send = () => {
      if (values.current.size === 0 || route.current === null) return;
      if (typeof navigator.sendBeacon !== "function") return;
      const pending = new Map(values.current);
      const body = JSON.stringify({
        url: route.current,
        navigationType: navigationType.current,
        metrics: [...pending].map(([name, metric]) => ({ name, value: metric.value })),
      });
      try {
        if (!navigator.sendBeacon("/api/vitals", new Blob([body], { type: "application/json" }))) {
          return;
        }
      } catch {
        // Keep the batch for the next lifecycle event; telemetry never breaks navigation.
        return;
      }
      for (const [name, metric] of pending) {
        accepted.current.set(name, metric);
        values.current.delete(name);
      }
    };

    // `visibilitychange` to hidden is the only event every browser reliably fires before a tab goes
    // away; `pagehide` covers the bfcache path Safari takes instead. Both call the same guarded
    // send, so a browser that fires both still sends once.
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") send();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", send);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", send);
    };
  }, []);

  return null;
}
