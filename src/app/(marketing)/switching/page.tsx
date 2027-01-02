import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { SwitchHubPage, switchHubMetadata } from "./SwitchHubPage";

export const instant = true;

export const generateMetadata = () => switchHubMetadata(DEFAULT_DIVER_LOCALE);

export default function EnglishSwitchHubPage() {
  return <SwitchHubPage locale={DEFAULT_DIVER_LOCALE} />;
}
