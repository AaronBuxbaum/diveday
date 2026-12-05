import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { MarketingFooter } from "@/components/MarketingFooter";
import { SHELL_TITLE_CLASS } from "@/components/ui/typography";
import { WATER_AREAS, WATER_REGIONS } from "@/features/public-site/water-areas";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import { WATER_INDEX_PATH, waterAreaPath } from "@/lib/public-site/public-routes";
import { openGraphSite } from "@/lib/public-site/site-metadata";

export const instant = true;

export async function generateMetadata(): Promise<Metadata> {
  const t = diverTranslator(await requestLocale());
  const title = `${t("waterToday.title")} — DiveDay`;
  const description = t("waterToday.indexDescription");
  return {
    title,
    description,
    alternates: { canonical: WATER_INDEX_PATH },
    openGraph: { ...openGraphSite, title, description, url: WATER_INDEX_PATH },
  };
}

/**
 * **The water today** (glossary): the list of areas, by region. Each area's
 * page carries the numbers; this page only gets a diver to theirs.
 */
export default async function WaterIndexPage() {
  await connection();
  const t = diverTranslator(await requestLocale());
  return (
    <div className="flex flex-1 flex-col">
      <main className="mx-auto w-full max-w-xl flex-1 px-6 py-12 sm:py-16">
        <h1 className={`${SHELL_TITLE_CLASS} text-balance`}>{t("waterToday.title")}</h1>
        <p className="mt-2 max-w-prose text-pretty text-muted">
          {t("waterToday.indexDescription")}
        </p>
        <nav aria-label={t("waterToday.listLabel")} className="mt-8 space-y-8">
          {WATER_REGIONS.map((region) => (
            <section key={region} aria-labelledby={`region-${region}`}>
              <h2 id={`region-${region}`} className="text-sm font-medium text-muted">
                {t(`waterToday.regions.${region}`)}
              </h2>
              <ul className="-mx-2 mt-2 divide-y divide-border border-y border-border">
                {WATER_AREAS.filter((area) => area.region === region).map((area) => (
                  <li key={area.slug}>
                    <Link
                      href={waterAreaPath(area.slug)}
                      className="block px-2 py-4 font-medium transition-colors hover:bg-surface-sunken hover:text-primary focus-visible:focus-ring-inset"
                    >
                      {area.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </nav>
      </main>
      <MarketingFooter />
    </div>
  );
}
