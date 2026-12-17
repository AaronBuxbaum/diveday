"use client";

// i18n-exempt-file: error-boundary copy, ADR 20260803-error-boundary-copy-bridge.
import { ErrorPage } from "@/components/ErrorPage";

/** A backstop for the boat surfaces (overview, guests, manifest, prep). */
export default function TripError({ reset }: { error: Error; reset: () => void }) {
  return (
    <ErrorPage
      title="That didn’t go through"
      // Not "loading", as on the shop boundary: a tap that throws on marina Wi-Fi does not fail to
      // *load* anything.
      body="This screen ran into a problem. Your last change may not have saved — tap to try again."
      resetLabel="Try again"
      onReset={reset}
      size="boat"
    />
  );
}
