import { SPANISH } from "@/i18n/address-locale";
import { PrivacyPage, privacyMetadata } from "../../privacy/PrivacyPage";

export const instant = true;

export const generateMetadata = () => privacyMetadata(SPANISH);

export default function SpanishPrivacyPage() {
  return <PrivacyPage locale={SPANISH} />;
}
