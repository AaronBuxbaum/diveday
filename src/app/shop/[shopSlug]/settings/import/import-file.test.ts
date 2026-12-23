import { describe, expect, it } from "vitest";
import {
  type ImportDraft,
  type ImportDraftEvent,
  importDraftReducer,
  NO_IMPORT,
} from "./import-file";

const today = "2026-10-10";
const csv = "Diver,Contact\nAna Reyes,ana@example.com\n";
const source = new File([csv], "divers.csv");
const other = new File([""], "other.csv");
const answer = { headers: { Neopreno: "wetsuit_size" as const }, levels: {} };

function draftAfter(...events: ImportDraftEvent[]): ImportDraft {
  return events.reduce(importDraftReducer, NO_IMPORT);
}
const chosen: ImportDraftEvent = { type: "chosen", source };
const read: ImportDraftEvent = { type: "read", source, csv, today };

function readFile(draft: ImportDraft) {
  if (draft.file.at !== "read") throw new Error(`the file is ${draft.file.at}`);
  return draft.file;
}

describe("importDraftReducer", () => {
  it("previews the file it was last given, and drops an earlier one's late text", () => {
    expect(readFile(draftAfter(chosen, read)).prepared.rows).toEqual([]);
    const second = draftAfter(chosen, { type: "chosen", source: other }, read);
    expect(second.file).toMatchObject({ at: "reading", name: "other.csv" });
    expect(importDraftReducer(second, { type: "refused", source })).toBe(second);
    expect(importDraftReducer(second, { type: "refused", source: other }).file).toEqual({
      at: "unreadable",
      name: "other.csv",
    });
  });

  it("previews again when a column is matched by hand, and forgets the match check", () => {
    const checked = draftAfter(chosen, read, {
      type: "matchesAnswered",
      revision: 1,
      matches: { status: "error" },
    });
    expect(readFile(checked).matches).toEqual({ status: "error" });
    const matched = importDraftReducer(checked, {
      type: "columnMatched",
      header: "Diver",
      field: "full_name",
      today,
    });
    expect(matched.revision).toBe(2);
    expect(readFile(matched).matches).toBeNull();
    expect(readFile(matched).prepared.rows).toHaveLength(1);
    const unmatched = importDraftReducer(matched, {
      type: "columnMatched",
      header: "Diver",
      field: null,
      today,
    });
    expect(readFile(unmatched).manual).toEqual({});
  });

  it("maps the columns with a useful answer, and says when there was none", () => {
    const named = "name,Neopreno\nAna Reyes,M\n";
    const mapped = draftAfter(
      chosen,
      { type: "read", source, csv: named, today },
      { type: "assistAnswered", revision: 1, answer, today },
    );
    expect(mapped.revision).toBe(2);
    const { assist, prepared } = readFile(mapped);
    expect(assist).toEqual({ at: "mapped", answer });
    expect(prepared.mapping.map((entry) => entry.field)).toContain("wetsuit_size");
    const empty = { headers: {}, levels: {} };
    for (const useless of [null, empty]) {
      const draft = draftAfter(chosen, read, {
        type: "assistAnswered",
        revision: 1,
        answer: useless,
        today,
      });
      expect(draft).toMatchObject({ revision: 1, file: { assist: { at: "nothing" } } });
    }
  });

  it("drops an answer about an older preview", () => {
    const draft = draftAfter(chosen, read, { type: "assistAnswered", revision: 1, answer, today });
    const matches = { status: "error" as const };
    expect(importDraftReducer(draft, { type: "matchesAnswered", revision: 1, matches })).toBe(
      draft,
    );
  });
});
