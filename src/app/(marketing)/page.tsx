import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { HomePage, homeMetadata } from "./HomePage";

export const instant = true;

export const generateMetadata = () => homeMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishHomePage() {
  return <HomePage locale={DEFAULT_DIVER_LOCALE} />;
}
