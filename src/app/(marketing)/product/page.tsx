import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { ProductPage, productMetadata } from "./ProductPage";

export const instant = true;

export const generateMetadata = () => productMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishProductPage() {
  return <ProductPage locale={DEFAULT_DIVER_LOCALE} />;
}
