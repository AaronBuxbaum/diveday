import type { RollCallCausalContext } from "@/lib/boarding/roll-call-causality";

// Copy the context actually rendered before a fixture's ordinary next tap.
export function capturedBasis(context: RollCallCausalContext | undefined) {
  if (!context) throw new Error("expected displayed causal context");
  return { observedEvidenceIds: [...context.observedEvidenceIds], meetingDay: context.meetingDay };
}
