import type { CardinalDirection } from "@/lib/sites/marine-forecast";
import type { StaffTranslator } from "./staff-messages";

/**
 * A bearing code as the letters this reader's compass uses. Missing direction
 * returns an empty string for optional ICU interpolation.
 */
export function compassText(
  t: StaffTranslator,
  code: CardinalDirection | null | undefined,
): string {
  return code ? t(`shared.compass.${code}`) : "";
}
