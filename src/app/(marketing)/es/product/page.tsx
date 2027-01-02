import { SPANISH } from "@/i18n/address-locale";
import { ProductPage, productMetadata } from "../../product/ProductPage";

export const instant = true;

export const generateMetadata = () => productMetadata(SPANISH);

export default function SpanishProductPage() {
  return <ProductPage locale={SPANISH} />;
}
