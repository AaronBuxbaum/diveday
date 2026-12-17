import { Eyebrow } from "@/app/_components/Eyebrow";
import { ScreenDoor } from "@/app/_components/ScreenDoor";
import { ExportBundleFallback } from "@/components/MarketingScreenFallbacks";
import { MarketingMockup } from "@/components/MarketingSections";
import { BANNER_TITLE_CLASS } from "@/components/ui/typography";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { fullShopExport } from "@/lib/public-site/marketing";

/** `/pricing`'s "what happens to my records if I leave?" band. */
export function PricingExportBand({ locale }: { locale: DiverLocale }) {
  const t = diverTranslator(locale);
  return (
    <>
      {/* The mockup is a claim: it mirrors the real Settings → Data export element for element. */}
      <section id="export" className="scroll-mt-10 border-b border-border">
        <div className="mx-auto grid w-full max-w-7xl gap-10 px-6 py-16 lg:grid-cols-2 lg:items-center lg:py-24">
          <div>
            <Eyebrow>{t("marketing.pricing.dataExit.eyebrow")}</Eyebrow>
            <h2 className={`mt-4 ${BANNER_TITLE_CLASS} sm:text-4xl`}>
              {t("marketing.pricing.dataExit.title")}
            </h2>
            <p className="mt-6 max-w-xl text-base leading-7 text-pretty text-muted">
              {t(fullShopExport.termsKey)}
            </p>
            <ScreenDoor
              locale={locale}
              demoRole="owner"
              source="pricing-export"
              label={t("marketing.pricing.dataExit.door")}
            />
          </div>
          <MarketingMockup label={t("marketing.pricing.dataExit.mockupLabel")}>
            <ExportBundleFallback locale={locale} />
          </MarketingMockup>
        </div>
      </section>
    </>
  );
}
