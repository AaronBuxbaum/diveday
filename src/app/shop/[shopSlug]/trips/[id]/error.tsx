"use client";

// i18n-exempt-file: the "follow-up decision" this file used to flag is made — ADR
// 20260803-error-boundary-copy-bridge.
import { ErrorPage } from "@/components/ErrorPage";

/** A backstop for the boat surfaces (overview, guests, manifest, prep). */
export default function TripError({ reset }: { error: Error; reset: () => void }) {
  return (
    <ErrorPage
      title="That didn’t go through"
      // "loading" was wrong here for the same reason it was on the shop boundary: a tap that throws
      // on marina Wi-Fi did not fail to *load* anything.
      body="This screen ran into a problem. Your last change may not have saved — tap to try again."
      resetLabel="Try again"
      onReset={reset}
      size="boat"
    />
  );
}
