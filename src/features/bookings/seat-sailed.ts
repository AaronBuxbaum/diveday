/**
 * Evidence order for a non-cancelled booking: dock `boarded`/`not_boarded` wins; else any standing after-dive result means sailed; else `no_show`.
 * No dock result and no `no_show` leaves the count open through `listRollCallGaps`; this cannot grant `allHome`. Unsynced offline events stay invisible.
 */
export function seatSailed(input: {
  noShow: boolean;
  dockResult: "boarded" | "not_boarded" | null;
  /** Either word there means on the boat: `not_boarded` after a dive means did not come back. */
  afterDiveResultStands: boolean;
}): boolean {
  if (input.dockResult === "boarded") return true;
  if (input.dockResult === "not_boarded") return false;
  if (input.afterDiveResultStands) return true;
  return !input.noShow;
}
