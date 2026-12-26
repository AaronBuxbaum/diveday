"use client";

import { useSyncExternalStore } from "react";
import { LogoMark } from "@/components/Logo";
import { buttonClass } from "@/components/ui/button";
import { TapButton } from "@/components/ui/TapButton";
import { SHELL_TITLE_CLASS } from "@/components/ui/typography";
import { useCrashRecovery } from "@/components/use-crash-recovery";
import { CRASH_COPY, crashLocale } from "@/i18n/crash-copy";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { SUPPORT_EMAIL } from "@/lib/platform/platform-mail";
import { fontVariables } from "./_fonts/fonts";
import "./globals.css";

function reportCrash(error: Error) {
  void import("./sentry-client")
    .then(({ browserSentry }) => browserSentry?.captureException(error))
    .catch(() => {
      // The fallback must still work if telemetry cannot load.
    });
}

const languageNeverChanges = () => () => {};

/**
 * Replaces the entire root layout when it crashes (Next convention — it must
 * define its own <html>/<body>), so it re-imports globals.css itself rather
 * than inheriting it. Reports to Sentry (docs ADR
 * 20260727-sentry-error-monitoring-q7fk2p) — this is the one render failure
 * `onRequestError` in src/instrumentation.ts doesn't already see, since it
 * happens client-side after hydration. Sentry is dynamically imported at the
 * point of the crash, not statically at module scope, so the SDK never ships
 * in this route's bundle on the golden path where nobody ever sees this page
 * (docs/architecture/performance-budgets.md).
 */
export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { stale } = useCrashRecovery(error, reportCrash);
  const locale = useSyncExternalStore(
    languageNeverChanges,
    () => crashLocale(navigator.languages),
    () => DEFAULT_DIVER_LOCALE,
  );
  const copy = CRASH_COPY[locale];

  return (
    <html lang={locale} className={`${fontVariables} h-full antialiased`}>
      <body className="flex min-h-full flex-col items-center justify-center gap-6 bg-background px-6 text-center text-foreground">
        <span className="grid size-12 place-items-center rounded-inset bg-primary text-primary-foreground">
          <LogoMark className="size-6" />
        </span>
        <div className="max-w-md space-y-2">
          <h1 className={SHELL_TITLE_CLASS}>{copy.title}</h1>
          <p className="text-muted leading-7">{copy.body}</p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          <TapButton
            onClick={() => (stale ? window.location.reload() : reset())}
            className={buttonClass()}
          >
            {copy.tryAgain}
          </TapButton>
          <a href={`mailto:${SUPPORT_EMAIL}`} className={buttonClass({ variant: "outline" })}>
            {copy.email(SUPPORT_EMAIL)}
          </a>
        </div>
      </body>
    </html>
  );
}
