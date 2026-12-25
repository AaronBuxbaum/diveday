import type { ActionGates } from "@/features/platform/server-action";

export const checklistGate: ActionGates = [
  {
    allow: "manageSafetyChecklist",
    refusal: { landing: ["settings"], notice: "not-authorized" },
  },
];
