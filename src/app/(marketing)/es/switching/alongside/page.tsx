import { SPANISH } from "@/i18n/address-locale";
import {
  AlongsideSwitchPage,
  alongsideMetadata,
} from "../../../switching/alongside/AlongsideSwitchPage";

export const instant = true;

export const generateMetadata = () => alongsideMetadata(SPANISH);

export default function SpanishAlongsideSwitchPage() {
  return <AlongsideSwitchPage locale={SPANISH} />;
}
