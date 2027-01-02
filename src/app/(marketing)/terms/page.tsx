import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { TermsPage, termsMetadata } from "./TermsPage";

export const instant = true;

export const generateMetadata = () => termsMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishTermsPage() {
  return <TermsPage locale={DEFAULT_DIVER_LOCALE} />;
}
