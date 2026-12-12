import { nowDate } from "@/lib/time/clock";

export function diverSignatureFields(at: Date = nowDate()) {
  return {
    signedName: "Guest",
    signatureMethod: "typed_consent",
    consentedAt: at,
    signedAt: at,
    completedAt: at,
  };
}

export const noDiverSignature = {
  signatureMethod: null,
  consentedAt: null,
  signedAt: null,
  completedAt: null,
};
