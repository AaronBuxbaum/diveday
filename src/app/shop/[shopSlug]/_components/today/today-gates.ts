import type { ActionGate } from "@/features/platform/server-action";

export function hideFirstRunGate(): ActionGate {
  return { allow: "manageShopSettings", refusal: { landing: [] } };
}
