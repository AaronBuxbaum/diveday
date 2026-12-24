import { z } from "zod";
import type { ReadinessBlocker } from "@/lib/boarding/readiness";
import type { CrewCredentialSnapshot } from "@/lib/crew-and-boats/crew-credential-snapshot";
import { wordOf } from "@/lib/platform/word-shape";
import type { IncidentCertificationEvidence } from "@/lib/safety/incident-export-document";

type CapturedCard = IncidentCertificationEvidence & { reviewedByPersonId: string | null };
type WordIn<Name extends "requiredLevel" | "heldLevel" | "specialty"> = NonNullable<
  NonNullable<ReadinessBlocker["params"]>[Name]
>;

export const capturedCards: z.ZodType<CapturedCard[], CapturedCard[]> = z.array(
  z.object({
    kind: wordOf<CapturedCard["kind"]>(),
    agency: z.string(),
    level: z.string().nullable(),
    specialty: z.string().nullable(),
    identifier: z.string().nullable(),
    status: z.string(),
    reviewedAt: z.string().nullable(),
    reviewedByPersonId: z.string().nullable(),
    reviewedByName: z.string().nullable(),
    imported: z.boolean(),
    selfDeclared: z.boolean(),
  }),
);

export const readinessBlockers: z.ZodType<ReadinessBlocker[], ReadinessBlocker[]> = z.array(
  z.object({
    code: wordOf<ReadinessBlocker["code"]>(),
    params: z
      .object({
        requiredLevel: wordOf<WordIn<"requiredLevel">>().optional(),
        heldLevel: wordOf<WordIn<"heldLevel">>().optional(),
        heldUnverified: z.boolean().optional(),
        specialty: wordOf<WordIn<"specialty">>().optional(),
        age: z.number().optional(),
        minimumAge: z.number().optional(),
        formTitle: z.string().optional(),
        formMaxAge: z.number().optional(),
        endedCourseTripId: z.string().optional(),
      })
      .optional(),
  }),
);

export const crewCredentials: z.ZodType<CrewCredentialSnapshot[], CrewCredentialSnapshot[]> =
  z.array(
    z.object({
      kind: z.string(),
      issuedAt: z.string().nullable(),
      renewsAt: z.string().nullable(),
    }),
  );
