import type { UsageSample } from "@/lib/platform/cost-guardrails";
import type { Environment } from "@/lib/platform/env";
import type { Fetch } from "@/lib/platform/seam";

/**
 * Never answer "fine" because you could not look: absent credentials are `not_configured`, a failed read with credentials `unavailable`, both distinct from `ok` through the alert and the log.
 * `USAGE_`-prefixed variables: `VERCEL_` is Vercel's injected namespace.
 */

export type ProbeOptions = {
  readonly env?: Environment;
  readonly fetcher?: Fetch;
  readonly now?: Date;
};

/** Four probes plus the alert must fit in `maxDuration`; a silent provider is a supported state. */
const PROBE_TIMEOUT_MS = 15_000;

/** Vercel's charges stream is unbounded per account. Hitting the cap reports `unavailable`, never a truncated low number. */
export const MAX_RESPONSE_ROWS = 20_000;

export function unavailable(reason: string): UsageSample {
  return { status: "unavailable", reason };
}

/** So no probe forgets the abort signal: the difference between a slow provider and a wedged cron. */
export function probeRequest(token: string): RequestInit {
  return {
    headers: { authorization: `Bearer ${token}`, accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  };
}

/** `unauthorized`, `forbidden`, `rate_limited`, `http_<status>`: codes, never sentences. */
export function httpFailureReason(status: number): string {
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 429) return "rate_limited";
  return `http_${status}`;
}
