"use client";

// i18n-exempt-file: English by decision, not by deferral — ADR
// 20260803-error-boundary-copy-bridge. The general answer it records is that
// a layout renders *above* error.tsx and can therefore resolve boundary copy
// server-side; the diver bearer-token routes take that answer through
// DiverIntlProvider with a single `errorBoundary` namespace. Staff cannot use
// that mechanism: there is no StaffIntlProvider and staff copy deliberately
// never crosses to the client as a bundle (src/i18n/staff-messages.ts). The
// staff-shaped version is a `copy`-prop context — `staffTranslator` resolves
// three strings in the staff shell's `ShopChrome`, a tiny client provider
// carries them down — which ships no bundle and is the change to make here.
// (The shell's own layout resolves nothing; the translator
// lives in `_components/ShopChrome.tsx` with the rest of the request reads.)
// Until
// then these three strings stay English; the ADR names this as the known
// remainder rather than an unexamined tradeoff.
import { ErrorPage } from "@/components/ErrorPage";

/**
 * The shop-wide backstop — catches a render error on Today and every other staff surface that
 * doesn't already have its own closer boundary (the trip detail tree has one at
 * trips/[id]/error.tsx).
 */
export default function ShopError({ reset }: { error: Error; reset: () => void }) {
  return (
    <ErrorPage
      title="That didn’t go through"
      // **Not "loading".** This boundary catches a failed render *and* whatever else unwinds
      // through it, and it told the reader the screen failed to load when what had actually failed
      // might be their tap.
      body="This screen ran into a problem. Your last change may not have saved — tap to try again."
      resetLabel="Try again"
      onReset={reset}
      size="boat"
    />
  );
}
