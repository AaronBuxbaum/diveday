import { periodBounds, type UsageSample } from "@/lib/platform/cost-guardrails";
import type { Environment } from "@/lib/platform/env";

/** One month's Claude spend from the `claude_usage` ledger, read by the cron (`claudeSpendUsdBetween`) since `src/lib` reads no database. No key is `not_configured`; no reader or a throw is `unavailable`; only a number is `measured`. */
export type AnthropicSpendReader = (start: Date, end: Date) => Promise<number>;

export async function readAnthropicSpend({
  env,
  now,
  readSpendUsd,
}: {
  readonly env: Environment;
  readonly now: Date;
  readonly readSpendUsd?: AnthropicSpendReader;
}): Promise<UsageSample> {
  if (!env.ANTHROPIC_API_KEY?.trim()) return { status: "not_configured" };
  if (!readSpendUsd) return { status: "unavailable", reason: "no_reader" };
  const { start, end } = periodBounds("calendar_month", now);
  try {
    return { status: "measured", value: await readSpendUsd(start, end) };
  } catch {
    return { status: "unavailable", reason: "ledger_unreadable" };
  }
}
