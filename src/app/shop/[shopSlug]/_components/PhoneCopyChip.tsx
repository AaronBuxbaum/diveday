import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { PhoneCopyChipWords } from "./PhoneCopyChipWords";

const CHIP_WORDS = ["shared.offlineManifest.onThisPhone"] as const;

export function PhoneCopyChip(chip: { tripId: string; locale: string; timeZone: string }) {
  return (
    <StaffIntlProvider locale={chip.locale} timeZone={chip.timeZone} namespaces={CHIP_WORDS}>
      <PhoneCopyChipWords {...chip} />
    </StaffIntlProvider>
  );
}
