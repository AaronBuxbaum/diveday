import { SPANISH } from "@/i18n/address-locale";
import { AboutPage, aboutMetadata } from "../../about/AboutPage";

export const instant = true;

export const generateMetadata = () => aboutMetadata(SPANISH);

export default function SpanishAboutPage() {
  return <AboutPage locale={SPANISH} />;
}
