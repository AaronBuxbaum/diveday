import { createHash } from "node:crypto";
import {
  INCIDENT_EXPORT_HASH_VERSION,
  type IncidentExportDocument,
  type IncidentExportHashVersion,
  NOT_SENT_WAIVER,
} from "./incident-export-document";

/** The document's header without the two facts version 2 prints and does not seal. */
function unsealedMeta<T extends { generatedAt: string; generatedByName: string }>(
  meta: T,
): Omit<T, "generatedAt" | "generatedByName"> {
  const { generatedAt: _at, generatedByName: _by, ...rest } = meta;
  return rest;
}

/**
 * Whether a log holds anything no version-1 code could seal (ADR
 * 20261016-departure-log-code-v2): a seat or crew line from when the boat was
 * due out, an incident report, a seat turned away at the desk, or a
 * timeline line later than the log says it was made, which only a backdated
 * `generatedAt` produces.
 */
function holdsVersion2Facts(
  body: Pick<IncidentExportDocument, "meta" | "timeline" | "turnedAway"> &
    Partial<Pick<IncidentExportDocument, "incidentReports">>,
): boolean {
  const madeAt = Date.parse(body.meta.generatedAt);
  return (
    (body.incidentReports ?? []).length > 0 ||
    body.turnedAway.length > 0 ||
    body.timeline.some(
      (entry) => entry.kind === "roster_change" || Date.parse(entry.occurredAt) > madeAt,
    )
  );
}

/**
 * SHA-256 over the document's canonical JSON — the facts, not the rendered
 * words, so the same records hash identically in every locale. Field order is
 * fixed by construction above (`JSON.stringify` preserves insertion order),
 * which is what makes the hash reproducible.
 *
 * Why, at length: `docs/engineering/code-notes/lib-safety-incident-export.md`, "incidentExportContentHash".
 */
export function incidentExportContentHash(
  body: Omit<IncidentExportDocument, "contentHash" | "incidentReports" | "hashVersion"> &
    Partial<Pick<IncidentExportDocument, "incidentReports">>,
  version: IncidentExportHashVersion = INCIDENT_EXPORT_HASH_VERSION,
): string {
  if (version < 3 && body.roster.some((entry) => entry.certificationsAtCapture != null)) {
    throw new Error("A log with boarding certification evidence has no earlier integrity code.");
  }
  const { tripId: _tripId, shopSlug: _shopSlug, ...meta } = body.meta;
  const facts = {
    meta: version === 1 ? meta : unsealedMeta(meta),
    departureSummary: body.departureSummary,
    roster: body.roster.map((row) => {
      const {
        bookingId: _bookingId,
        waiverSupersededHold,
        certificationsStartedAt,
        certificationsCapturedAt,
        certificationsAtCapture,
        ...current
      } = row;
      // Versions 1 to 3 printed a retired refusal's seat as the absence. The
      // flag is not sealed, so it rewrites only a seat that prints a hold.
      const printsHold =
        current.waiver?.state === "medical_review" ||
        current.waiver?.state === "medical_not_cleared";
      const entry =
        version < 4 && waiverSupersededHold && printsHold
          ? { ...current, waiver: NOT_SENT_WAIVER }
          : current;
      if (version < 3) return entry;
      const { certifications: _currentCards, ...historical } = entry;
      return {
        ...historical,
        certificationsStartedAt,
        certificationsCapturedAt,
        certificationsAtCapture,
      };
    }),
    // Only when there is one, like the snags below.
    ...(body.turnedAway.length > 0
      ? { turnedAway: body.turnedAway.map(({ bookingId: _bookingId, ...entry }) => entry) }
      : {}),
    crew: body.crew.map(({ currentRatings: _currentRatings, ...entry }) => entry),
    executedDives: body.executedDives,
    preDepartureCheck: body.preDepartureCheck,
    // Only when there is one: an empty list leaves every earlier hash as it was.
    ...(body.sailedWithSnags.length > 0 ? { sailedWithSnags: body.sailedWithSnags } : {}),
    // Only when one was taken, so a log printed before snapshots existed (or
    // for a departure with none) keeps the code it was printed with.
    ...(body.boatSafety ? { boatSafety: body.boatSafety } : {}),
  };
  if (version === 1) {
    if (holdsVersion2Facts(body)) {
      throw new Error("A log holding what version 2 added has no version 1 code.");
    }
    const timeline = body.timeline.filter((entry) => entry.kind !== "roster_change");
    return createHash("sha256")
      .update(JSON.stringify({ ...facts, timeline }))
      .digest("hex");
  }
  return createHash("sha256")
    .update(
      JSON.stringify({
        hashVersion: version,
        ...facts,
        timeline: body.timeline,
        incidentReports: (body.incidentReports ?? []).map(
          ({ reportId: _reportId, ...report }) => report,
        ),
      }),
    )
    .digest("hex");
}
