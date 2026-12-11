import { configuredValue } from "@/lib/platform/configured";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";

/**
 * DiveDay's Sentry DSN (ADR 20260727-sentry-error-monitoring-q7fk2p).
 *
 * A DSN is not a secret -- it is designed to ship inside client bundles -- so
 * this one is compiled in rather than deployed as configuration, and the same
 * value covers server and browser.
 *
 * `NEXT_PUBLIC_SENTRY_DSN=` (set, empty) switches reporting off, which is what
 * `pnpm e2e:build` does so the test suite never reports to the real project.
 */
export const SENTRY_DSN = configuredValue(
  inlinedEnvironment.NEXT_PUBLIC_SENTRY_DSN,
  "https://65d405fac65b4705122fac6512beae95@o4511809221427200.ingest.us.sentry.io/4511809222672384",
);
