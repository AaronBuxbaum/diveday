import { SPANISH } from "@/i18n/address-locale";
import { SwitchHubPage, switchHubMetadata } from "../../switching/SwitchHubPage";

export const instant = true;

export const generateMetadata = () => switchHubMetadata(SPANISH);

export default function SpanishSwitchHubPage() {
  return <SwitchHubPage locale={SPANISH} />;
}
