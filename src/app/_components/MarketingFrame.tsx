import type { ReactNode } from "react";
import { enterDemoAction } from "@/app/actions/demo";
import { MarketingFooterView } from "@/components/MarketingFooterView";
import { MarketingNavView } from "@/components/MarketingNavView";
import type { DiverLocale } from "@/i18n/settings";

/**
 * The header and footer of a page built once per language (ADR 20270102-marketing-pages-built-per-language).
 * Nothing under it may read the request: one read would make the page wait for the app again.
 */
export function MarketingFrame({ locale, children }: { locale: DiverLocale; children: ReactNode }) {
  return (
    <div lang={locale} className="flex flex-1 flex-col">
      <MarketingNavView locale={locale} demoAction={enterDemoAction} />
      {children}
      <MarketingFooterView locale={locale} />
    </div>
  );
}
