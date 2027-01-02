import { SPANISH } from "@/i18n/address-locale";
import { TermsPage, termsMetadata } from "../../terms/TermsPage";

export const instant = true;

export const generateMetadata = () => termsMetadata(SPANISH);

export default function SpanishTermsPage() {
  return <TermsPage locale={SPANISH} />;
}
