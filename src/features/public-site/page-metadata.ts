import type { Metadata } from "next";
import { headers } from "next/headers";
import { ADDRESS_LOCALE_HEADER, languageAlternates, localizedPath } from "@/i18n/address-locale";
import { isDiverLocale } from "@/i18n/settings";
import { sharedLinkCard } from "@/lib/public-site/marketing";
import { openGraphSite } from "@/lib/public-site/site-metadata";

type PageWords = Record<"title" | "description", string>;

export async function publicPageMetadata({
  path,
  title,
  description,
  share = { title, description },
  card = "summary_large_image",
}: PageWords & {
  path: string;
  share?: PageWords;
  card?: "summary" | "summary_large_image";
}): Promise<Metadata> {
  const asked = (await headers()).get(ADDRESS_LOCALE_HEADER);
  const canonicalForThisAddress = localizedPath(path, isDiverLocale(asked) ? asked : null);
  return {
    title,
    description,
    alternates: { canonical: canonicalForThisAddress, languages: languageAlternates(path) },
    openGraph: {
      ...(card === "summary" ? openGraphSite : sharedLinkCard),
      ...share,
      url: canonicalForThisAddress,
    },
    twitter: { card, ...share },
  };
}
