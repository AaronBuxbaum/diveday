// Type-only: a value import would be a cycle and put zod back in every browser bundle.
import type { MutationDurationBeacon, WebVitalsBeacon } from "./web-vitals-beacon";

/**
 * Core Web Vitals (ADR 20260806-cloudwatch-rum-and-vitals), at Google's published thresholds.
 * `field` is the log key the metric filters in `infra/lib/observability.ts` read, so renaming one
 * silently counts nothing; `infra/lib/observability.test.ts` holds it.
 */
export const WEB_VITALS = [
  { name: "LCP", field: "lcp", good: 2_500, poor: 4_000, unit: "millisecond" },
  { name: "INP", field: "inp", good: 200, poor: 500, unit: "millisecond" },
  { name: "CLS", field: "cls", good: 0.1, poor: 0.25, unit: "score" },
  { name: "FCP", field: "fcp", good: 1_800, poor: 3_000, unit: "millisecond" },
  { name: "TTFB", field: "ttfb", good: 800, poor: 1_800, unit: "millisecond" },
] as const;

export type WebVitalName = (typeof WEB_VITALS)[number]["name"];
export type WebVitalRating = "good" | "needs_improvement" | "poor";

const byName = new Map(WEB_VITALS.map((vital) => [vital.name, vital]));

export const WEB_VITAL_NAMES = WEB_VITALS.map((vital) => vital.name) as [
  WebVitalName,
  ...WebVitalName[],
];

const MAX_ROUTE_LENGTH = 512;

/**
 * Reduces a caller-supplied URL to a capped path and query, so a stranger cannot write a host or
 * an arbitrary string into the log. Runs before the redaction, keeping a capability prefix first.
 */
export function normalizeBeaconPath(rawUrl: string): string {
  let url: URL;
  try {
    url = new URL(rawUrl, "https://beacon.invalid");
  } catch {
    return "[unparseable]";
  }
  return `${url.pathname}${url.search}`.slice(0, MAX_ROUTE_LENGTH);
}

export function ratingFor(name: WebVitalName, value: number): WebVitalRating {
  const vital = byName.get(name);
  if (!vital) return "needs_improvement";
  if (value <= vital.good) return "good";
  return value > vital.poor ? "poor" : "needs_improvement";
}

/**
 * One log line per page view, not per metric, to cut ingest. `route` arrives already redacted; a
 * repeated metric keeps the last value, the one that describes the visit.
 */
export function webVitalsLogContext(
  beacon: WebVitalsBeacon,
  route: string,
): Record<string, string | number> {
  const context: Record<string, string | number> = { route };
  if (beacon.navigationType) context.navigationType = beacon.navigationType;
  for (const metric of beacon.metrics) {
    const vital = byName.get(metric.name);
    if (!vital) continue;
    // CLS is a fraction; a fractional millisecond is noise.
    const value =
      vital.unit === "score"
        ? Math.round(metric.value * 10_000) / 10_000
        : Math.round(metric.value);
    context[vital.field] = value;
    context[`${vital.field}Rating`] = ratingFor(metric.name, metric.value);
  }
  return context;
}

export function mutationDurationLogContext(
  mutation: MutationDurationBeacon["mutations"][number],
): Record<string, string | number> {
  return {
    action: mutation.action,
    durationMs: Math.round(mutation.durationMs * 10) / 10,
  };
}
