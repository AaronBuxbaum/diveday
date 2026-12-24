"use client";

import { useTranslations } from "next-intl";
import { ErrorPage } from "@/components/ErrorPage";

/** A backstop for the boat surfaces (overview, guests, manifest, prep). */
export default function TripError({ reset }: { error: Error; reset: () => void }) {
  const t = useTranslations("errorBoundary");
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
