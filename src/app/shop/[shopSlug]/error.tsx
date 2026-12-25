"use client";

import { ErrorPage } from "@/components/ErrorPage";
import { useBoundaryTranslations } from "@/i18n/ErrorBoundaryIntlProvider";

/**
 * The shop-wide backstop — catches a render error on Today and every other staff surface that
 * doesn't already have its own closer boundary (the trip detail tree has one at
 * trips/[id]/error.tsx). The words never say "loading": what failed might be the reader's tap
 * rather than the screen.
 */
export default function ShopError({ reset }: { error: Error; reset: () => void }) {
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
