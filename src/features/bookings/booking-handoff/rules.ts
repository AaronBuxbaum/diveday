import { certificationRank } from "@/lib/boarding/readiness";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import { MINUTE_MS, nowDate } from "@/lib/time/clock";
import { isCompletedWaiverCurrent, type WaiverStateFields } from "@/lib/waivers/waivers";

/**
 * The door remembers who opened it (ADR 20260906-before-you-ask, decision 3). The pure half: handoff lifetime, which facts fold, and the never-list held by test.
 * A card is never verified here, a head count never inferred, a medical answer never carried, and the emergency contact's phone never shown.
 */
export const HANDOFF_TTL_MS = 10 * MINUTE_MS;
/** Not `from` (the marketing tag): this is a bearer credential on the telemetry redaction list (`src/lib/platform/capability-urls.ts`). */
const HANDOFF_QUERY_PARAM = "handoff";
/** One cold-email link per diver per hour (H-20260906-diveday-fill-already-knows b), keyed on the delivery row. */
export const HANDOFF_OFFER_COOLDOWN_MS = 60 * MINUTE_MS;

export type KnownDiverFact =
  | { kind: "card"; level: CertificationLevel; keptAt: Date }
  | { kind: "waiver"; keptAt: Date }
  | { kind: "own_gear"; keptAt: Date }
  | { kind: "sizes"; keptAt: Date }
  | { kind: "contact"; name: string };

/** Never folded, at any depth (`rules.test.ts`). The lead's own `phone` is absent on purpose: it prefills the form field. */
export const NEVER_HANDED_OFF = [
  "answers",
  "medical",
  "medicalAnswers",
  "medicalAlert",
  "responses",
  "dateOfBirth",
  "emergencyContactPhone",
  "identifier",
  "declaredIdentifier",
  "partySize",
  "capacity",
] as const;

export type KnownDiverSources = {
  certifications: readonly {
    level: CertificationLevel;
    status: "pending" | "verified";
    reviewedAt: Date | null;
    importedAt: Date | null;
    createdAt: Date;
  }[];
  waivers: readonly WaiverStateFields[];
  currentTemplateGeneration: number | null;
  rentalFit: {
    rentsBcd: boolean;
    rentsRegulator: boolean;
    rentsWetsuit: boolean;
    rentsMask: boolean;
    rentsFins: boolean;
    rentsWeights: boolean;
    bcdSize: string | null;
    wetsuitSize: string | null;
    bootSize: string | null;
    finSize: string | null;
    fitStatedAt: Date | null;
    updatedAt: Date;
  } | null;
  emergencyContact: { name: string | null; phone: string | null } | null;
  now?: Date;
};

/** Only facts the shop already holds, in panel order; anything absent renders nothing. */
export function foldKnownDiverFacts(sources: KnownDiverSources): KnownDiverFact[] {
  const now = sources.now ?? nowDate();
  const facts: KnownDiverFact[] = [];

  const verified = sources.certifications
    .filter((verifiedCard) => verifiedCard.status === "verified")
    .sort((a, b) => certificationRank(b.level) - certificationRank(a.level));
  const card = verified[0];
  if (card) {
    facts.push({
      kind: "card",
      level: card.level,
      keptAt: card.reviewedAt ?? card.importedAt ?? card.createdAt,
    });
  }

  const standing = sources.waivers
    .filter((record) => isCompletedWaiverCurrent(record, sources.currentTemplateGeneration, now))
    .map((record) => record.signedAt ?? record.completedAt)
    .filter((at): at is Date => at !== null)
    .sort((a, b) => b.getTime() - a.getTime());
  const waiverAt = standing[0];
  if (waiverAt) facts.push({ kind: "waiver", keptAt: waiverAt });

  const fit = sources.rentalFit;
  if (fit) {
    const keptAt = fit.fitStatedAt ?? fit.updatedAt;
    const rentsNothing =
      !fit.rentsBcd && !fit.rentsRegulator && !fit.rentsWetsuit && !fit.rentsMask && !fit.rentsFins;
    const hasSizes = Boolean(fit.bcdSize || fit.wetsuitSize || fit.bootSize || fit.finSize);
    if (rentsNothing) facts.push({ kind: "own_gear", keptAt });
    else if (hasSizes) facts.push({ kind: "sizes", keptAt });
  }

  const contact = sources.emergencyContact;
  if (contact?.name && contact.phone) facts.push({ kind: "contact", name: contact.name });

  return facts;
}

export function handoffHref(path: string, token: string): string {
  return `${path}?${HANDOFF_QUERY_PARAM}=${encodeURIComponent(token)}`;
}
