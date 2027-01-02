import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { PrivacyPage, privacyMetadata } from "./PrivacyPage";

export const instant = true;

export const generateMetadata = () => privacyMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishPrivacyPage() {
  return <PrivacyPage locale={DEFAULT_DIVER_LOCALE} />;
}
