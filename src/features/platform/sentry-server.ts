import type * as SentrySdk from "@sentry/nextjs";
import { SENTRY_DSN } from "@/features/platform/sentry-dsn";
import { readEnv } from "@/lib/platform/env";

/** Sentry for cron and webhook routes, loaded on first use so a cold start (or a 401) never evaluates the 1.2 MB SDK. No DSN, never imported, calls answer `undefined`. A failed load throws nothing. */
type Sdk = typeof SentrySdk;

let loading: Promise<Sdk | null> | undefined;

function sdk(): Promise<Sdk | null> {
  if (!SENTRY_DSN) return Promise.resolve(null);
  // Not remembered: one transient failure must not silence the instance.
  loading ??= import("@sentry/nextjs").catch(() => {
    loading = undefined;
    return null;
  });
  return loading;
}

/** Sentry's free plan allows one Cron Monitor: with `SENTRY_CRON_MONITORS` set, other slugs skip check-in. Failures still reach Sentry and CloudWatch. */
function monitorAllowed(slug: string): boolean {
  const list = readEnv("SENTRY_CRON_MONITORS")
    ?.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  return !list?.length || list.includes(slug);
}

export const sentry = {
  async captureException(
    ...args: Parameters<Sdk["captureException"]>
  ): Promise<string | undefined> {
    return (await sdk())?.captureException(...args);
  },
  async captureMessage(...args: Parameters<Sdk["captureMessage"]>): Promise<string | undefined> {
    return (await sdk())?.captureMessage(...args);
  },
  async captureCheckIn(...args: Parameters<Sdk["captureCheckIn"]>): Promise<string | undefined> {
    if (!monitorAllowed(args[0].monitorSlug)) return undefined;
    return (await sdk())?.captureCheckIn(...args);
  },
};
