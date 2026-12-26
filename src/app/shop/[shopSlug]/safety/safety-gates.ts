import type { ActionGate } from "@/features/platform/server-action";

export function drillLogGate(): ActionGate {
  return {
    allow: "viewShopReports",
    refusal: { notice: "drill-invalid", landing: ["safety", "drills"] },
  };
}
