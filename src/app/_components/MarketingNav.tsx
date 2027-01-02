import { enterDemoAction } from "@/app/actions/demo";
import { MarketingNavView } from "@/components/MarketingNavView";
import { requestLocale } from "@/i18n/request";
import { DEFAULT_DIVER_LOCALE, type DiverLocale } from "@/i18n/settings";

/** The marketing header on a page rendered per visit; a page built ahead of time uses `MarketingFrame`. */
export async function MarketingNav({ locale }: { locale?: DiverLocale } = {}) {
  return (
    <MarketingNavView locale={locale ?? (await requestLocale())} demoAction={enterDemoAction} />
  );
}

/** What {@link MarketingNav} looks like until the reader's language is known. */
export function MarketingNavFallback() {
  return <MarketingNavView locale={DEFAULT_DIVER_LOCALE} pending demoAction={enterDemoAction} />;
}
