import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { AlongsideSwitchPage, alongsideMetadata } from "./AlongsideSwitchPage";

export const instant = true;

export const generateMetadata = () => alongsideMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishAlongsideSwitchPage() {
  return <AlongsideSwitchPage locale={DEFAULT_DIVER_LOCALE} />;
}
