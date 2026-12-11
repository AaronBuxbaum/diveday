import type { EnvKey } from "./env";

export type InlinedKey = Extract<EnvKey, "NODE_ENV" | `NEXT_PUBLIC_${string}`>;

export const inlinedEnvironment = {
  get NODE_ENV() {
    return process.env.NODE_ENV;
  },
  get NEXT_PUBLIC_ARCGIS_API_KEY() {
    return process.env.NEXT_PUBLIC_ARCGIS_API_KEY;
  },
  get NEXT_PUBLIC_DIVEDAY_BUILD_ID() {
    return process.env.NEXT_PUBLIC_DIVEDAY_BUILD_ID;
  },
  get NEXT_PUBLIC_RUM_APP_MONITOR_ID() {
    return process.env.NEXT_PUBLIC_RUM_APP_MONITOR_ID;
  },
  get NEXT_PUBLIC_RUM_GUEST_ROLE_ARN() {
    return process.env.NEXT_PUBLIC_RUM_GUEST_ROLE_ARN;
  },
  get NEXT_PUBLIC_RUM_IDENTITY_POOL_ID() {
    return process.env.NEXT_PUBLIC_RUM_IDENTITY_POOL_ID;
  },
  get NEXT_PUBLIC_RUM_REGION() {
    return process.env.NEXT_PUBLIC_RUM_REGION;
  },
  get NEXT_PUBLIC_RUM_SAMPLE_RATE() {
    return process.env.NEXT_PUBLIC_RUM_SAMPLE_RATE;
  },
  get NEXT_PUBLIC_SENTRY_DSN() {
    return process.env.NEXT_PUBLIC_SENTRY_DSN;
  },
} satisfies { readonly [K in InlinedKey]: string | undefined };
