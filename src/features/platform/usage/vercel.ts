import { z } from "zod";
import { periodBounds, type UsageSample } from "@/lib/platform/cost-guardrails";
import type { Environment } from "@/lib/platform/env";
import { liveEnvironment } from "@/lib/platform/env";
import { externalHttpBlocked, type Fetch } from "@/lib/platform/seam";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import {
  httpFailureReason,
  MAX_RESPONSE_ROWS,
  type ProbeOptions,
  probeRequest,
  unavailable,
} from "./probe";

/**
 * Vercel charges this period from `GET /v1/billing/charges`: newline-delimited JSON, FOCUS v1.3 rows.
 * Not verified against a live response: every field optional, unrecognized rows contribute nothing, and no usable row is `unavailable`, never $0. Check the first logged figure against the dashboard.
 */

/** Prefer `BilledCost`, fall back to `EffectiveCost`. */
const focusChargeRowSchema = z
  .object({
    BilledCost: z.number().finite().optional(),
    EffectiveCost: z.number().finite().optional(),
  })
  .passthrough();

export type VercelSpendResult = {
  readonly sample: UsageSample;
  /** Logged so a zero reading is legible. */
  readonly rows: number;
};

function credentials(env: Environment): { token: string; teamId: string } | null {
  const token = env.USAGE_VERCEL_TOKEN?.trim();
  const teamId = env.USAGE_VERCEL_TEAM_ID?.trim();
  if (!token || !teamId) return null;
  return { token, teamId };
}

/** `measured` only when a charge row parsed; see `./probe.ts`. */
export async function fetchVercelSpend(options: ProbeOptions = {}): Promise<VercelSpendResult> {
  const env = options.env ?? liveEnvironment();
  const fetcher: Fetch = options.fetcher ?? fetch;
  const now = options.now ?? nowDate();

  const configured = credentials(env);
  if (!configured) return { sample: { status: "not_configured" }, rows: 0 };
  if (externalHttpBlocked(env, fetcher)) {
    // Credentials exist but external HTTP is off: "could not measure", not "nothing configured".
    return { sample: unavailable("external_http_disabled"), rows: 0 };
  }

  const { start, end } = periodBounds("calendar_month", now);
  const query = new URLSearchParams({
    teamId: configured.teamId,
    // `end` is the exclusive start of next month.
    from: calendarDateInTimezone(start, "UTC"),
    to: calendarDateInTimezone(new Date(end.getTime() - 1), "UTC"),
  });

  let response: Response;
  try {
    response = await fetcher(
      `https://api.vercel.com/v1/billing/charges?${query}`,
      probeRequest(configured.token),
    );
  } catch {
    return { sample: unavailable("network_error"), rows: 0 };
  }
  if (!response.ok) return { sample: unavailable(httpFailureReason(response.status)), rows: 0 };

  let body: string;
  try {
    body = await response.text();
  } catch {
    return { sample: unavailable("body_read_error"), rows: 0 };
  }

  const lines = body.split("\n");
  if (lines.length > MAX_RESPONSE_ROWS) {
    // A truncated sum would read low, the one direction a cost monitor must never round.
    return { sample: unavailable("response_too_large"), rows: lines.length };
  }

  let total = 0;
  let rows = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    const row = focusChargeRowSchema.safeParse(parsed);
    if (!row.success) continue;
    const cost = row.data.BilledCost ?? row.data.EffectiveCost;
    if (cost === undefined) continue;
    total += cost;
    rows += 1;
  }

  // A real account mid-month has charge rows; $0 here would be a false all clear.
  if (rows === 0) return { sample: unavailable("no_charge_rows"), rows: 0 };

  // Not clamped: `evaluateCeiling` downgrades a negative total to `unavailable`, surfacing the oddity.
  return { sample: { status: "measured", value: total }, rows };
}
