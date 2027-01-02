import { requestLocale } from "@/i18n/request";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { MarketingFooterView } from "./MarketingFooterView";

/** The marketing footer on a page rendered per visit; a page built ahead of time uses `MarketingFrame`. */
export async function MarketingFooter() {
  return <MarketingFooterView locale={await requestLocale()} />;
}

/** What {@link MarketingFooter} looks like until the reader's language is known. */
export function MarketingFooterFallback() {
  return <MarketingFooterView locale={DEFAULT_DIVER_LOCALE} />;
}
