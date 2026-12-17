import type { UsageSample } from "@/lib/platform/cost-guardrails";
import { liveEnvironment } from "@/lib/platform/env";
import { nowDate } from "@/lib/time/clock";
import { type AnthropicSpendReader, readAnthropicSpend } from "./anthropic";
import { fetchNeonUsage, type NeonProjectUsage } from "./neon";
import type { ProbeOptions } from "./probe";
import { fetchVercelSpend } from "./vercel";

/**
 * A ceiling with no entry ends up `unobservable`: correct for `console_only`, a visible bug for `polled`.
 * Probes run concurrently and each is guarded, so one provider down never costs the other's reading or ends the cron.
 */
export async function collectUsageEvidence(
  options: ProbeOptions & {
    readonly readAnthropicSpendUsd?: AnthropicSpendReader;
  } = {},
): Promise<{ samples: Record<string, UsageSample>; neonProjects: readonly NeonProjectUsage[] }> {
  const now = options.now ?? nowDate();
  const probeOptions = { ...options, now };

  const [vercel, neon, anthropic] = await Promise.all([
    fetchVercelSpend(probeOptions).catch((): { sample: UsageSample } => ({
      sample: { status: "unavailable", reason: "probe_threw" },
    })),
    fetchNeonUsage(probeOptions).catch(() => {
      const sample: UsageSample = { status: "unavailable", reason: "probe_threw" };
      return { compute: sample, storage: sample, egress: sample, projects: 0, projectUsage: [] };
    }),
    readAnthropicSpend({
      env: options.env ?? liveEnvironment(),
      now,
      readSpendUsd: options.readAnthropicSpendUsd,
    }).catch((): UsageSample => ({ status: "unavailable", reason: "probe_threw" })),
  ]);

  return {
    neonProjects: neon.projectUsage,
    samples: {
      vercel_spend: vercel.sample,
      neon_compute: neon.compute,
      neon_storage: neon.storage,
      neon_egress: neon.egress,
      anthropic_spend: anthropic,
    },
  };
}

/** Keep the alert cron's established metric contract while retaining detail for reports. */
export async function collectUsageSamples(
  options: Parameters<typeof collectUsageEvidence>[0] = {},
): Promise<Record<string, UsageSample>> {
  return (await collectUsageEvidence(options)).samples;
}
