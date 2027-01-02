import { SPANISH } from "@/i18n/address-locale";
import { HomePage, homeMetadata } from "../HomePage";

export const instant = true;

export const generateMetadata = () => homeMetadata(SPANISH);

export default function SpanishHomePage() {
  return <HomePage locale={SPANISH} />;
}
