import type { DemoRoleId } from "@/lib/demo/demo-roles";

/**
 * **The names a demo shop and the drawn marketing screens use**: people, boats, sites and cards.
 * A name is the same in every language, so these are data and not message-bundle copy.
 */
export const DEMO_CAST: Record<DemoRoleId, string> = {
  owner: "Dana Reyes",
  instructor: "Marcus Webb",
  divemaster: "Keiko Tanaka",
  captain: "Sal Moretti",
  diver: "Public Guest",
};

export const SAMPLE = {
  shop: "Blue Mantis Divers",
  release: "Blue Mantis Diving Release",
  heldDiver: "Diego Alvarez",
  heldDiverBookedAs: "Mateo Rossi",
  readyDiver: "Priya Sharma",
  aboardDiver: "Tom Okafor",
  reef: "Molasses Reef",
  wreck: "City of Washington",
  tripLine: ["French Reef", "Mantis II", DEMO_CAST.divemaster].join(" · "),
  course: "Open Water Diver",
  card: "PADI Advanced Open Water",
} as const;

/** A release and its medical form are signed in English only, so the drawn one reads that way too. */
export const SAMPLE_RELEASE = {
  heading: "Release of Liability, Waiver of Claims, and Assumption of Risk",
  opening: "I understand that scuba diving, snorkeling, and boat travel carry inherent risks",
  medicalQuestion: "I am over 45 years of age.",
} as const;
