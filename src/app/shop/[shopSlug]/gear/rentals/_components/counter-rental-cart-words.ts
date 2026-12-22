import type { StaffTranslator } from "@/i18n/staff-messages";
import type { O2CleanStanding } from "@/lib/gear/gear";
/**
 * What a tank's row says once its gas is EANx: a lapsed O2 cleaning and one never recorded each
 * with the next move; null when the cleaning stands or the unit is not a tank.
 */
export function o2CleanWarning(
  t: StaffTranslator,
  label: string,
  standing: O2CleanStanding | null,
): string | null {
  if (standing === "lapsed") return t("counterRentals.new.o2CleanLapsed", { label });
  if (standing === "never") return t("counterRentals.new.o2CleanNever", { label });
  return null;
}
