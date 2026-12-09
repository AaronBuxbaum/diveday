import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { BANNER_TITLE_CLASS, SUB_TITLE_CLASS } from "@/components/ui/typography";
import { diverTranslator } from "@/i18n/messages";
import type { DiverLocale } from "@/i18n/settings";
import { GUIDE_BAND_CLASS } from "./guide";

/** Source coverage is distinct from the importer’s supported input fields. */
export function FareHarborTransferScope({ locale }: { locale: DiverLocale }) {
  const t = diverTranslator(locale);
  return (
    <dl className="mt-6 divide-y divide-border border-y border-border">
      {(["contacts", "bookings", "certs", "evidence", "payments"] as const).map((row) => (
        <div key={row} className="grid gap-2 py-5 sm:grid-cols-[15rem_1fr] sm:gap-6">
          <dt className="font-semibold">
            {t(`marketing.guides.fareharbor.transferScope.rows.${row}.title`)}
          </dt>
          <dd>
            <p className="font-medium">
              {t(`marketing.guides.fareharbor.transferScope.rows.${row}.route`)}
            </p>
            <p className="mt-1 text-sm leading-6 text-muted">
              {t(`marketing.guides.fareharbor.transferScope.rows.${row}.review`)}
            </p>
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function FareHarborTransferChoice({ locale }: { locale: DiverLocale }) {
  const t = diverTranslator(locale);
  return (
    <section aria-labelledby="transfer-choice-title" className="border-b border-border bg-surface">
      <div className={GUIDE_BAND_CLASS}>
        <h2 id="transfer-choice-title" className={BANNER_TITLE_CLASS}>
          {t("marketing.guides.fareharbor.transferChoice.title")}
        </h2>
        <p className="mt-4 font-semibold">{t("marketing.guides.fareharbor.transferChoice.note")}</p>
        <div className="mt-8 grid gap-8 sm:grid-cols-2">
          {(["keep", "move"] as const).map((choice) => (
            <div key={choice} className="border-t border-border pt-5">
              <h3 className={SUB_TITLE_CLASS}>
                {t(`marketing.guides.fareharbor.transferChoice.${choice}Title`)}
              </h3>
              <p className="mt-3 leading-7 text-muted">
                {t(`marketing.guides.fareharbor.transferChoice.${choice}Body`)}
              </p>
              <p className="mt-4 text-sm font-medium leading-6">
                {t(`marketing.guides.fareharbor.transferChoice.${choice}Flow`)}
              </p>
              <p className="mt-3 text-sm leading-6 text-muted">
                {t(`marketing.guides.fareharbor.transferChoice.${choice}Review`)}
              </p>
            </div>
          ))}
        </div>
        <Link
          href="#scope"
          className={buttonClass({ variant: "link", flush: true, className: "mt-6" })}
        >
          {t("marketing.guides.fareharbor.transferChoice.scopeLink")}
        </Link>
      </div>
    </section>
  );
}
