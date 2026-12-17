import { configuredValue } from "@/lib/platform/configured";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";

/** ADR 20260727-sentry-error-monitoring-q7fk2p: a DSN is public by design, so it is compiled in. `NEXT_PUBLIC_SENTRY_DSN=` (set, empty) switches reporting off, as `pnpm e2e:build` does. */
export const SENTRY_DSN = configuredValue(
  inlinedEnvironment.NEXT_PUBLIC_SENTRY_DSN,
  "https://65d405fac65b4705122fac6512beae95@o4511809221427200.ingest.us.sentry.io/4511809222672384",
);
