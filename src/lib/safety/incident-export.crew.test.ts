import { describe, expect, it } from "vitest";
import {
  baseInput,
  diver,
  manifestCrew,
  manifestsFor,
} from "@/test/substrate-fixtures/lib/incident-export-test-fixtures";
import { buildIncidentExport } from "./incident-export";

/**
 * The surface-interval column of a SHA-256-sealed document that goes to an
 * investigator or a treating physician. It used to measure from the previous
 * *recorded* dive rather than the dive numbered one lower, so a day where dive
 * 2 was never written up reported dive 3's interval as the whole gap since
 * dive 1 -- a longer, more conservative-looking profile than the diver's day
 * actually was, which is the one direction this document must never err.
 */
/**
 * ADR 20260828-a-missing-diver-gets-a-sentence. The departure log is the
 * document a coastguard, an insurer or DAN actually reads, and until this it
 * could say a diver did not come back and nothing about what happened next.
 */
/**
 * The incident export answers "what rating did each professional
 * hold", not only "what job did they do". The job stays in `roles`; the
 * standing rating the job does not already say rides beside it.
 */
describe("a crew member's rating on the incident export", () => {
  it("carries the rating beside the day's job", () => {
    const doc = buildIncidentExport(
      baseInput({
        manifests: manifestsFor(
          [diver("b1", "Ana Diaz")],
          [
            manifestCrew({
              id: "p7",
              fullName: "Keiko Tanaka",
              roles: ["divemaster"],
              standingRatings: ["assistant_instructor"],
            }),
          ],
        ),
      }),
    );
    expect(doc.crew[0]).toMatchObject({
      fullName: "Keiko Tanaka",
      roles: ["divemaster"],
      currentRatings: ["assistant_instructor"],
    });
  });

  it("carries an empty list, never a placeholder, for somebody with no rating to add", () => {
    const doc = buildIncidentExport(baseInput());
    expect(doc.crew[0]?.currentRatings).toEqual([]);
  });

  it("leaves the rating out of the integrity code, so a later promotion keeps old printouts matching", () => {
    const crewWith = (standingRatings: string[]) =>
      buildIncidentExport(
        baseInput({
          manifests: manifestsFor(
            [diver("b1", "Ana Diaz")],
            [
              manifestCrew({
                id: "p7",
                fullName: "Keiko Tanaka",
                roles: ["divemaster"],
                standingRatings,
              }),
            ],
          ),
        }),
      );
    expect(crewWith(["assistant_instructor"]).contentHash).toBe(crewWith([]).contentHash);
    expect(crewWith(["instructor"]).contentHash).toBe(crewWith([]).contentHash);
  });
});

describe("the timeline carries what the crew observed", () => {
  it("prints the sentence beside the mark it belongs to", () => {
    const doc = buildIncidentExport(
      baseInput({
        events: [
          {
            subjectKind: "diver",
            subjectName: "Ana Diaz",
            checkpoint: "after_dive_1",
            status: "not_boarded",
            source: "offline",
            recordedByName: "Captain Sol",
            note: "Surfaced 200 m north, picked up by Reef Runner at 14:31.",
            occurredAt: new Date("2026-08-04T14:31:00.000Z"),
            createdAt: new Date("2026-08-04T14:31:00.000Z"),
          },
        ],
      }),
    );
    expect(doc.timeline[0]).toMatchObject({
      action: "not_boarded",
      note: "Surfaced 200 m north, picked up by Reef Runner at 14:31.",
    });
  });

  it("omits the key entirely when nobody wrote anything", () => {
    // Not carried as null: a departure where nothing was written hashes to
    // exactly what it hashed to before the field existed, so adding the
    // capability did not invalidate a single already-generated document.
    const doc = buildIncidentExport(baseInput());
    expect(doc.timeline[0]).not.toHaveProperty("note");
  });
});
