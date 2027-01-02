import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { SpreadsheetSwitchPage, spreadsheetMetadata } from "./SpreadsheetSwitchPage";

export const instant = true;

export const generateMetadata = () => spreadsheetMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishSpreadsheetSwitchPage() {
  return <SpreadsheetSwitchPage locale={DEFAULT_DIVER_LOCALE} />;
}
