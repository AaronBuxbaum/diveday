"use client";

import { useEffect } from "react";
import type { DiverLocale } from "@/i18n/settings";

/** Puts the language the reader picked on `<html lang>`, which the static root layout can only guess. */
export function DocumentLanguage({ locale }: { locale: DiverLocale }) {
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  return null;
}
