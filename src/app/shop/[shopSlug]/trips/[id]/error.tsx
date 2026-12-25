"use client";

import { ErrorPage } from "@/components/ErrorPage";
import { useBoundaryTranslations } from "@/i18n/ErrorBoundaryIntlProvider";

/** A backstop for the boat surfaces (overview, guests, manifest, prep). */
export default function TripError({ reset }: { error: Error; reset: () => void }) {
  const t = useBoundaryTranslations("errorBoundary");
  return (
    <ErrorPage
      title={t("title")}
      body={t("bodyUnsaved")}
      resetLabel={t("tryAgain")}
      onReset={reset}
      size="boat"
    />
  );
}
