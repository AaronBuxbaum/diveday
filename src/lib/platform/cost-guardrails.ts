import { nowDate } from "@/lib/time/clock";

/**
 * Every external ceiling worth watching, and the arithmetic that turns a sample into `ok` /
 * `warn` / `over`. AWS has its own budget (ADR 20260802-aws-cost-guardrails); this covers the other
 * vendors. Alert-only: nothing here disables or throttles anything.
 */

export const COST_PROVIDERS = ["vercel", "neon", "sentry", "meta_whatsapp", "anthropic"] as const;
type CostProvider = (typeof COST_PROVIDERS)[number];

/** A UTC calendar month: a denominator and a dedupe window, not an invoice's billing anniversary. */
const CEILING_PERIODS = ["calendar_month"] as const;
export type CeilingPeriod = (typeof CEILING_PERIODS)[number];

export const CEILING_UNITS = ["usd", "compute_unit_hour", "gib", "gib_month", "event"] as const;
type CeilingUnit = (typeof CEILING_UNITS)[number];

/** `console_only` ceilings exist only on a vendor console and evaluate to `unobservable`, never `ok`. */
type CeilingObservability = "polled" | "console_only";

/** What the provider does at the ceiling, read conservatively for the lowest plan. */
type CeilingOverflow = "bills_overage" | "suspends" | "drops";

export type CostCeiling = {
  /** Appears in the alert key and the log line. */
  readonly id: string;
  readonly provider: CostProvider;
  readonly metric: string;
  readonly unit: CeilingUnit;
  readonly ceiling: number;
  readonly period: CeilingPeriod;
  /** Strictly between 0 and 1. */
  readonly warnAt: number;
  readonly observability: CeilingObservability;
  readonly overflow: CeilingOverflow;
};

/**
 * Every `ceiling` is DiveDay's own chosen guardrail, not a quoted plan allowance, which changes too
 * often to pin; set above normal running cost.
 */
export const COST_CEILINGS: readonly CostCeiling[] = [
  {
    // The whole Vercel invoice: the failure this catches is "the total moved".
    id: "vercel_spend",
    provider: "vercel",
    metric: "billed_cost",
    unit: "usd",
    ceiling: 60,
    period: "calendar_month",
    warnAt: 0.5,
    observability: "polled",
    overflow: "bills_overage",
  },
  {
    // Exhausted Neon compute suspends the database, so warn earlier.
    id: "neon_compute",
    provider: "neon",
    metric: "compute_unit_hours",
    unit: "compute_unit_hour",
    ceiling: 300,
    period: "calendar_month",
    warnAt: 0.4,
    observability: "polled",
    overflow: "suspends",
  },
  {
    // Byte-months as GiB-months, Neon's billing unit; not current size.
    id: "neon_storage",
    provider: "neon",
    metric: "storage_gib_month",
    unit: "gib_month",
    ceiling: 50,
    period: "calendar_month",
    warnAt: 0.6,
    observability: "polled",
    overflow: "bills_overage",
  },
  {
    id: "neon_egress",
    provider: "neon",
    metric: "egress_gib",
    unit: "gib",
    ceiling: 100,
    period: "calendar_month",
    warnAt: 0.6,
    observability: "polled",
    overflow: "bills_overage",
  },
  {
    // Past the quota Sentry drops events, so monitoring goes quiet; no stats token minted yet.
    id: "sentry_errors",
    provider: "sentry",
    metric: "error_events",
    unit: "event",
    ceiling: 50_000,
    period: "calendar_month",
    warnAt: 0.6,
    observability: "console_only",
    overflow: "drops",
  },
  // WhatsApp has no verified platform allowance or payer. Its account-scoped
  // delivered-message ledger is usage evidence, not a fabricated 1,000-conversation
  // ceiling. Invoice/rate reconciliation stays explicit and unknown until verified.
  {
    // Sums `claude_usage` (ADR 20261018-claude-assists); the per-shop cap is what switches off.
    id: "anthropic_spend",
    provider: "anthropic",
    metric: "billed_cost",
    unit: "usd",
    ceiling: 200,
    period: "calendar_month",
    warnAt: 0.5,
    observability: "polled",
    overflow: "bills_overage",
  },
];

/**
 * One reading of one metric. `not_configured`, `unavailable` and `unobservable` are never
 * flattened into `ok`: a monitor that reports fine because it could not measure is worse than none.
 */
export type UsageSample =
  | { readonly status: "measured"; readonly value: number }
  | { readonly status: "not_configured" }
  | { readonly status: "unavailable"; readonly reason: string }
  | { readonly status: "unobservable" };

/** `ok` / `warn` / `over` are measurements; the rest admit none happened. */
const CEILING_LEVELS = [
  "ok",
  "warn",
  "over",
  "not_configured",
  "unavailable",
  "unobservable",
] as const;
export type CeilingLevel = (typeof CEILING_LEVELS)[number];

export type CeilingEvaluation = {
  readonly ceilingId: string;
  readonly provider: CostProvider;
  readonly metric: string;
  readonly unit: CeilingUnit;
  readonly period: CeilingPeriod;
  readonly periodKey: string;
  readonly overflow: CeilingOverflow;
  readonly level: CeilingLevel;
  readonly value: number | null;
  readonly ceiling: number;
  readonly fraction: number | null;
  readonly reason?: string;
};

const PERIODS: Record<
  CeilingPeriod,
  { keyFor: (instant: Date) => string; boundsOf: (instant: Date) => { start: Date; end: Date } }
> = {
  calendar_month: {
    keyFor: (instant) => {
      const year = instant.getUTCFullYear();
      const month = `${instant.getUTCMonth() + 1}`.padStart(2, "0");
      return `${year}-${month}`;
    },
    boundsOf: (instant) => {
      const year = instant.getUTCFullYear();
      const month = instant.getUTCMonth();
      return {
        start: new Date(Date.UTC(year, month, 1)),
        end: new Date(Date.UTC(year, month + 1, 1)),
      };
    },
  },
};

/** The period a sample at `instant` belongs to, as a sortable UTC key. */
export function periodKeyFor(period: CeilingPeriod, instant: Date = nowDate()): string {
  return PERIODS[period].keyFor(instant);
}

/** The half-open interval `[start, end)` a period covers. */
export function periodBounds(
  period: CeilingPeriod,
  instant: Date = nowDate(),
): { start: Date; end: Date } {
  return PERIODS[period].boundsOf(instant);
}

/**
 * One sample's verdict: at the ceiling is `over`, at `warnAt` is `warn`. A measured value that is
 * not finite and non-negative is `unavailable`, never a small reading.
 */
export function evaluateCeiling(
  ceiling: CostCeiling,
  sample: UsageSample,
  instant: Date = nowDate(),
): CeilingEvaluation {
  const base = {
    ceilingId: ceiling.id,
    provider: ceiling.provider,
    metric: ceiling.metric,
    unit: ceiling.unit,
    period: ceiling.period,
    periodKey: periodKeyFor(ceiling.period, instant),
    overflow: ceiling.overflow,
    ceiling: ceiling.ceiling,
  } as const;

  if (sample.status === "not_configured") {
    return { ...base, level: "not_configured", value: null, fraction: null };
  }
  if (sample.status === "unobservable") {
    return { ...base, level: "unobservable", value: null, fraction: null };
  }
  if (sample.status === "unavailable") {
    return { ...base, level: "unavailable", value: null, fraction: null, reason: sample.reason };
  }
  if (!Number.isFinite(sample.value) || sample.value < 0) {
    return {
      ...base,
      level: "unavailable",
      value: null,
      fraction: null,
      reason: "invalid_sample",
    };
  }
  // A non-positive ceiling is a registry bug, reported as a failure to measure.
  if (!Number.isFinite(ceiling.ceiling) || ceiling.ceiling <= 0) {
    return {
      ...base,
      level: "unavailable",
      value: sample.value,
      fraction: null,
      reason: "invalid_ceiling",
    };
  }

  const fraction = sample.value / ceiling.ceiling;
  const level: CeilingLevel = fraction >= 1 ? "over" : fraction >= ceiling.warnAt ? "warn" : "ok";
  return { ...base, level, value: sample.value, fraction };
}

export function evaluateCeilings(
  samples: Readonly<Record<string, UsageSample>>,
  instant: Date = nowDate(),
  ceilings: readonly CostCeiling[] = COST_CEILINGS,
): CeilingEvaluation[] {
  return ceilings.map((ceiling) =>
    evaluateCeiling(
      ceiling,
      // An unsampled `polled` ceiling means a probe was never wired; show it.
      samples[ceiling.id] ?? { status: "unobservable" },
      instant,
    ),
  );
}

export const ALERTING_LEVELS = ["warn", "over"] as const;
export type AlertingLevel = (typeof ALERTING_LEVELS)[number];

export function isAlertingLevel(level: CeilingLevel): level is AlertingLevel {
  return level === "warn" || level === "over";
}

/** This ceiling, period and level: a later `over` still sends after a `warn`. */
export function ceilingAlertKey(evaluation: CeilingEvaluation, level: AlertingLevel): string {
  return `usage-ceiling/${evaluation.ceilingId}/${evaluation.periodKey}/${level}`;
}

/** Whole percent of the ceiling; null in, null out. */
export function ceilingPercent(fraction: number | null): number | null {
  return fraction === null ? null : Math.round(fraction * 100);
}
