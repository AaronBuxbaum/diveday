import type { ActionGates } from "@/features/platform/server-action";

/** The gate each kind's own edit form takes, so a draft or a save is never wider than the edit. */
export function gateFor(kind: string): ActionGates {
  if (kind === "trip") {
    return [{ allow: "configureTrips", refusal: { notice: "not-authorized", landing: ["trips"] } }];
  }
  if (kind === "course") {
    return [
      {
        allow: "editCourseTemplates",
        refusal: { notice: "not-authorized", landing: ["courses"] },
      },
    ];
  }
  return "staff";
}
