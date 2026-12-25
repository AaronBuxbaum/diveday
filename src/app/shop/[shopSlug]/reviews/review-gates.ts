import type { ActionGate, ActionGates } from "@/features/platform/server-action";

export function replyToReviewsGate(): ActionGate {
  return {
    allow: "replyToReviews",
    refusal: { notice: "not-authorized", landing: ["reviews"] },
  };
}

export const privatePulseGate: ActionGates = [
  {
    allow: "readPrivateRecapPulse",
    refusal: { notice: "pulse-not-authorized", landing: ["reviews"] },
  },
];
