import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { pricingMetadata } from "./metadata";
import { PricingPage } from "./PricingPage";

export const instant = true;

export const generateMetadata = () => pricingMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishPricingPage() {
  return <PricingPage locale={DEFAULT_DIVER_LOCALE} />;
}
