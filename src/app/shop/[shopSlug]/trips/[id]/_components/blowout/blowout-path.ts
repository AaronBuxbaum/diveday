import { shopPath } from "@/lib/platform/staff-notices";

/** Where a departure's blow-out is worked: the departure itself in its blow-out state. */
export function blowoutPath(shopSlug: string, tripId: string): string {
  return `${shopPath(shopSlug, "trips", tripId)}?blowout=1`;
}
