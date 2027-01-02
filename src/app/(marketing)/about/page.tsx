import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { AboutPage, aboutMetadata } from "./AboutPage";

export const instant = true;

export const generateMetadata = () => aboutMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishAboutPage() {
  return <AboutPage locale={DEFAULT_DIVER_LOCALE} />;
}
