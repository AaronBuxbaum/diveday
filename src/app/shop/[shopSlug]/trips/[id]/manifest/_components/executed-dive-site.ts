import type { PlanChangeReason } from "@/lib/trips/plan-change";

/** Where the boat really went, and why that was not the plan. */
export type ExecutedDiveSite = {
  siteId: string;
  siteName: string;
  reason: PlanChangeReason | "";
  note: string;
};

export type ExecutedDiveSiteEvent =
  | { type: "siteTyped"; name: string; siteId: string; plannedSiteId: string | undefined }
  | { type: "reasonChosen"; reason: PlanChangeReason | "" }
  | { type: "noteTyped"; note: string };

export function executedDiveSiteReducer(
  site: ExecutedDiveSite,
  event: ExecutedDiveSiteEvent,
): ExecutedDiveSite {
  switch (event.type) {
    case "siteTyped": {
      const { name: siteName, siteId } = event;
      const backToThePlan =
        siteId !== "" && siteId === event.plannedSiteId && site.siteId !== siteId;
      return backToThePlan
        ? { siteId, siteName, reason: "", note: "" }
        : { ...site, siteId, siteName };
    }
    case "reasonChosen":
      return { ...site, reason: event.reason };
    case "noteTyped":
      return { ...site, note: event.note };
  }
}
