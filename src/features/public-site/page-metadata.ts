import type { Metadata } from "next";
import { languageAlternates, localizedPath } from "@/i18n/address-locale";
import type { DiverLocale } from "@/i18n/settings";
import { sharedLinkCard } from "@/lib/public-site/marketing";
import { openGraphSite } from "@/lib/public-site/site-metadata";

type PageWords = Record<"title" | "description", string>;

export function publicPageMetadata({
  locale,
  path,
  title,
  description,
  share = { title, description },
  card = "summary_large_image",
}: PageWords & {
  locale: DiverLocale;
  path: string;
  share?: PageWords;
  card?: "summary" | "summary_large_image";
}): Metadata {
  const canonical = localizedPath(path, locale);
  return {
    title,
    description,
    alternates: { canonical, languages: languageAlternates(path) },
    openGraph: {
      ...(card === "summary" ? openGraphSite : sharedLinkCard),
      ...share,
      url: canonical,
    },
    twitter: { card, ...share },
  };
}
