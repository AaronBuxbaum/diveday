import { canPersonReadMedicalAlert } from "@/db/accounts/authz";
import type { ActionGate, ActionGates } from "@/features/platform/server-action";

const DIVERS = ["divers"];

export const addDiverGate: ActionGates = [
  { allow: "addDiver", refusal: { notice: "not-authorized", landing: DIVERS } },
];

export function mergePairGate({ sourceId }: { readonly sourceId: string }): ActionGates {
  return [
    {
      allow: "mergeDiver",
      refusal: { notice: "not-authorized-merge", landing: ["divers", sourceId] },
    },
  ];
}

export function mergeDiverGate(): ActionGate {
  return { allow: "mergeDiver", refusal: { notice: "not-authorized-merge", landing: DIVERS } };
}

export function deleteDiverGate(): ActionGate {
  return { allow: "deleteDiver", refusal: { notice: "not-authorized-delete", landing: DIVERS } };
}

export function eraseDiverGate(): ActionGate {
  return {
    allow: "erasePersonalData",
    refusal: { notice: "not-authorized-erase", landing: DIVERS },
  };
}

export function eraseGuardianEmailGate(): ActionGate {
  return {
    allow: "erasePersonalData",
    refusal: { notice: "not-authorized-guardian-email", landing: DIVERS },
  };
}

export function overrideFitGate(): ActionGate {
  return {
    allow: "overrideGearRequest",
    refusal: { notice: "not-authorized-fit", landing: DIVERS },
  };
}

export function recordDrysuitGate(): ActionGate {
  return {
    allow: "recordDrysuitExperience",
    refusal: { notice: "drysuit-experience-not-authorized", landing: DIVERS },
  };
}

export function exportComputerDivesGate(): ActionGate {
  return { allow: "exportShopData", refusal: { landing: DIVERS } };
}

export function medicalAnswersGate(): ActionGate {
  return { allow: "readMedicalAnswers", refusal: { landing: DIVERS } };
}

export function medicalAlertOnRecordGate(): ActionGate {
  return { allow: canPersonReadMedicalAlert, refusal: { landing: DIVERS } };
}
