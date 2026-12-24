import { redactBreadcrumb, redactEvent, SENTRY_DATA_COLLECTION } from "@/app/observability";
import { deferSentry } from "@/features/platform/sentry-browser";
import { SENTRY_DSN } from "@/features/platform/sentry-dsn";
import { inlinedEnvironment } from "@/lib/platform/inlined-env";
import { runWhenIdle } from "@/lib/platform/run-when-idle";

export const browserSentry =
  SENTRY_DSN && typeof window !== "undefined"
    ? deferSentry({
        load: () => import("./sentry-browser-sdk"),
        init: (Sentry) =>
          Sentry.init({
            dsn: SENTRY_DSN,
            environment: inlinedEnvironment.NODE_ENV,
            tracesSampleRate: 0,
            dataCollection: SENTRY_DATA_COLLECTION,
            // CloudWatch RUM logs a failed Cognito exchange (offline, flaky network, ad blocker) as
            // an error; it is telemetry failing, not the app.
            ignoreErrors: [/^CWR:/],
            beforeSend: redactEvent,
            beforeBreadcrumb: redactBreadcrumb,
          }),
        target: window,
        whenIdle: runWhenIdle,
      })
    : undefined;
