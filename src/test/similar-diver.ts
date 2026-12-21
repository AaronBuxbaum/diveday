import type { SimilarDiver } from "@/lib/people/diver-choice-types";

export function aSimilarDiver(overrides: Partial<SimilarDiver> = {}): SimilarDiver {
  return {
    id: "person-1",
    fullName: "Nadia Ruiz",
    email: null,
    phone: null,
    dateOfBirth: null,
    lastDiveDayAt: null,
    ...overrides,
  };
}
