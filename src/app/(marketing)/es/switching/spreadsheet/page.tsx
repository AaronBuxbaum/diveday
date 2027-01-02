import { SPANISH } from "@/i18n/address-locale";
import {
  SpreadsheetSwitchPage,
  spreadsheetMetadata,
} from "../../../switching/spreadsheet/SpreadsheetSwitchPage";

export const instant = true;

export const generateMetadata = () => spreadsheetMetadata(SPANISH);

export default function SpanishSpreadsheetSwitchPage() {
  return <SpreadsheetSwitchPage locale={SPANISH} />;
}
