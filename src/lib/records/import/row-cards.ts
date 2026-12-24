import { trimmedOrNull } from "@/lib/platform/text";
import {
  cardNumber,
  isTechnicalCertName,
  isTrueish,
  normalizeAgency,
  normalizeLevel,
  normalizeSpecialty,
  saysNotVerified,
  specialtiesNamed,
} from "./cards";
import type { ImportAgency } from "./fields";
import { assistedLevel, type ImportAssist } from "./mapping";
import type {
  ImportIssue,
  PreparedCardStatus,
  PreparedCert,
  PreparedNitrox,
  PreparedSpecialty,
  RowCells,
} from "./types";

function specialtyCards(
  cell: RowCells,
  {
    levelRaw,
    certNumber,
    agency,
    agencyKnown,
    sourceLabel,
    cardStatus,
    issues,
  }: {
    levelRaw: string | null;
    certNumber: string | null;
    agency: ImportAgency;
    agencyKnown: boolean;
    sourceLabel: string | null;
    cardStatus: PreparedCardStatus;
    issues: ImportIssue[];
  },
) {
  const specialtyRaw = trimmedOrNull(cell("specialty"));
  // A specialty column, or a level/certification column that names one ("PADI
  // Deep Diver") — the shape a rival's certification export actually takes, one
  // row per card (ADR 20260725-import-specialty-cards).
  const specialtySource = specialtyRaw ?? (normalizeSpecialty(levelRaw) ? levelRaw : null);
  // An agency number identifies the *diver*, not the card: a PADI diver's Deep
  // and Wreck cards carry the same PADI number (glossary — "C-card"). So a
  // specialty column legitimately uses this row's card number when it has no
  // number column of its own, and a cell naming two specialties becomes two
  // cards under that one number — a specialty card is keyed on the specialty
  // as well, and each lands with its gate held either way.
  const specialtyNumber =
    cardNumber(trimmedOrNull(cell("specialty_certification_number"))) ?? certNumber;
  const namedSpecialties = specialtiesNamed(specialtySource);
  const specialties: PreparedSpecialty[] = [];
  if (specialtySource && namedSpecialties.length === 0) {
    issues.push({
      level: "warning",
      code: "specialty_not_gated",
      params: { specialty: specialtySource ?? undefined },
    });
  } else if (namedSpecialties.length > 0) {
    if (!specialtyNumber) {
      issues.push({
        level: "warning",
        code: "specialty_no_card_number",
        params: { specialty: specialtySource ?? undefined },
      });
    } else {
      for (const named of namedSpecialties) {
        specialties.push({
          agency,
          specialty: named,
          identifier: specialtyNumber,
          sourceLabel,
          status: cardStatus,
        });
      }
      issues.push({
        level: "info",
        code:
          cardStatus === "verified" ? "specialty_imported_verified" : "specialty_imported_pending",
        params: { count: namedSpecialties.length },
      });
      if (!agencyKnown) {
        issues.push({
          level: "info",
          code: "agency_unrecognized",
        });
      }
    }
  }
  return { specialtySource, specialties };
}

function ladderCard({
  levelRaw,
  specialtySource,
  assist,
  certNumber,
  agency,
  agencyKnown,
  sourceLabel,
  cardStatus,
  issues,
}: {
  levelRaw: string | null;
  specialtySource: string | null;
  assist: ImportAssist | undefined;
  certNumber: string | null;
  agency: ImportAgency;
  agencyKnown: boolean;
  sourceLabel: string | null;
  cardStatus: PreparedCardStatus;
  issues: ImportIssue[];
}): PreparedCert | null {
  let cert: PreparedCert | null = null;
  // A level column that names a specialty is never *also* read as a ladder
  // rung — whether or not that is where this row's specialty came from. The
  // test has to be on what the column says, not on which column won above: a
  // row carrying `specialty` = "Deep" *and* `certification_level` =
  // "Advanced Wreck Diver" would otherwise file a technical wreck rating as a
  // verified Advanced Open Water card, which clears its gate on the spot.
  const levelNamesSpecialty = specialtiesNamed(levelRaw).length > 0;
  if (levelRaw && levelNamesSpecialty && specialtySource !== levelRaw) {
    issues.push({
      level: "warning",
      code: "level_names_specialty",
      params: { level: levelRaw },
    });
  }
  if (levelRaw && !levelNamesSpecialty) {
    const known = normalizeLevel(levelRaw);
    const level = known ?? assistedLevel(assist, levelRaw);
    const levelStatus: PreparedCardStatus = known ? cardStatus : "pending";
    if (!level && isTechnicalCertName(levelRaw)) {
      // Named separately from the generic "isn't a level" note, because this is
      // the case a shop would otherwise assume came across: it looks like a
      // rung ("Advanced Nitrox"), and it used to import as one.
      issues.push({
        level: "warning",
        code: "level_is_technical",
        params: { level: levelRaw },
      });
    } else if (!level) {
      issues.push({
        level: "warning",
        code: "level_not_gated",
        params: { level: levelRaw },
      });
    } else if (!certNumber) {
      issues.push({
        level: "warning",
        code: "level_no_card_number",
        params: { level: levelRaw },
      });
    } else {
      cert = {
        agency,
        level,
        identifier: certNumber,
        sourceLabel,
        status: levelStatus,
      };
      issues.push({
        level: "info",
        code: levelStatus === "verified" ? "cert_imported_verified" : "cert_imported_pending",
      });
      if (!agencyKnown) {
        issues.push({
          level: "info",
          code: "agency_unrecognized",
        });
      }
    }
  }
  return cert;
}

function nitroxCard(
  cell: RowCells,
  {
    numberMapped,
    agency,
    sourceLabel,
    nitroxStatus,
    issues,
  }: {
    numberMapped: boolean;
    agency: ImportAgency;
    sourceLabel: string | null;
    nitroxStatus: PreparedCardStatus;
    issues: ImportIssue[];
  },
): PreparedNitrox | null {
  let nitrox: PreparedNitrox | null = null;
  if (isTrueish(cell("nitrox_certified")) || numberMapped) {
    const flagged =
      isTrueish(cell("nitrox_certified")) ||
      Boolean(trimmedOrNull(cell("nitrox_certification_number")));
    const nitroxNumber = cardNumber(trimmedOrNull(cell("nitrox_certification_number")));
    if (flagged && nitroxNumber) {
      nitrox = { agency, identifier: nitroxNumber, sourceLabel, status: nitroxStatus };
      issues.push({
        level: "info",
        // Split the same way the level and specialty cards are, and for the
        // same reason: `nitroxStatus` follows the source file's own
        // verification column, so a row it calls unverified lands `pending` —
        // which `nitroxBlocker` answers `nitrox_pending` to. One code for
        // both told a staffer the card arrived verified when it had not.
        code: nitroxStatus === "verified" ? "nitrox_imported_verified" : "nitrox_imported_pending",
      });
    } else if (flagged) {
      issues.push({
        // `warning`, like `level_no_card_number` beside it and for the same
        // reason: the source claimed a card and none came across. A diver
        // whose old system called them nitrox-certified arrives with no
        // nitrox card at all, and a nitrox-required departure holds them —
        // which a staffer only learns in time if this row is not filed under
        // the notes they skim.
        level: "warning",
        code: "nitrox_no_card_number",
      });
    }
  }
  return nitrox;
}

/** Every card one row claims: the ladder card, the specialties and the nitrox card. */
export function rowCards(
  cell: RowCells,
  {
    assist,
    assistedCards,
    nitroxNumberMapped,
    sourceLabel,
    issues,
  }: {
    assist: ImportAssist | undefined;
    assistedCards: boolean;
    nitroxNumberMapped: boolean;
    sourceLabel: string | null;
    issues: ImportIssue[];
  },
): { cert: PreparedCert | null; specialties: PreparedSpecialty[]; nitrox: PreparedNitrox | null } {
  // The prior system's own verification column, when it has one. A card only
  // lands `verified` on the premise that the shop's system already checked it
  // (ADR 20260724-import-verified-cards) — where the file says outright that it
  // hadn't, that premise is gone and the card is a claim for staff to review.
  const statusRaw = cell("certification_status");
  const sourceSaysUnverified = saysNotVerified(statusRaw);
  if (sourceSaysUnverified) {
    issues.push({
      level: "warning",
      code: "card_marked_unverified",
      params: { status: trimmedOrNull(statusRaw) ?? "" },
    });
  }
  const cardStatus: PreparedCardStatus =
    sourceSaysUnverified || assistedCards ? "pending" : "verified";
  // Same answer for every card kind on the row: only the source's own status
  // can downgrade one.
  const nitroxStatus: PreparedCardStatus = cardStatus;

  const levelRaw = trimmedOrNull(cell("certification_level"));
  const certNumber = cardNumber(trimmedOrNull(cell("certification_number")));
  const { agency, recognized: agencyKnown } = normalizeAgency(cell("certification_agency"));
  const { specialtySource, specialties } = specialtyCards(cell, {
    levelRaw,
    certNumber,
    agency,
    agencyKnown,
    sourceLabel,
    cardStatus,
    issues,
  });

  // Certification: imported as verified-and-flagged, and only with a real card
  // number (ADR 20260724-import-verified-cards). The prior system already
  // checked it; DiveDay trusts that, marks it imported, and surfaces a one-tap
  // staff confirm rather than re-capturing it as an unverified claim.
  const cert = ladderCard({
    levelRaw,
    specialtySource,
    assist,
    certNumber,
    agency,
    agencyKnown,
    sourceLabel,
    cardStatus,
    issues,
  });

  // Nitrox: imported as a verified-and-flagged card, and only against a real
  // card number. Enriched-air fills read the verified card; the imported
  // marker keeps it distinguishable and fills are still re-checked at fill time.
  const nitrox = nitroxCard(cell, {
    numberMapped: nitroxNumberMapped,
    agency,
    sourceLabel,
    nitroxStatus,
    issues,
  });

  return { cert, specialties, nitrox };
}
