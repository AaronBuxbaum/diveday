import { SPANISH } from "@/i18n/address-locale";
import { pricingMetadata } from "../../pricing/metadata";
import { PricingPage } from "../../pricing/PricingPage";

export const instant = true;

export const generateMetadata = () => pricingMetadata(SPANISH);

export default function SpanishPricingPage() {
  return <PricingPage locale={SPANISH} />;
}
