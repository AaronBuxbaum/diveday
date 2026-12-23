import {
  type ImportAssist,
  type ImportField,
  type ManualImportMapping,
  type PreparedImport,
  prepareContactImport,
} from "@/lib/records/import";
import type { previewContactImportAction } from "./actions";

type ImportMatches = Awaited<ReturnType<typeof previewContactImportAction>>;

/** Claude's reading of the columns: not had, asked for and of no use, or in the preview. */
type ColumnAssist = { at: "none" } | { at: "nothing" } | { at: "mapped"; answer: ImportAssist };

export type ReadImport = {
  at: "read";
  name: string;
  csv: string;
  manual: ManualImportMapping;
  assist: ColumnAssist;
  /** The preview of exactly this text and these mappings. */
  prepared: PreparedImport;
  matches: ImportMatches | null;
};

export type ImportFile =
  | { at: "none" }
  | { at: "reading"; name: string; source: File }
  | { at: "unreadable"; name: string }
  | ReadImport;

/** `revision` moves with every change to what an import would send, so a late answer is dropped. */
export type ImportDraft = { revision: number; file: ImportFile };

export type ImportDraftEvent =
  | { type: "chosen"; source: File }
  | { type: "read"; source: File; csv: string; today: string }
  | { type: "refused"; source: File }
  | { type: "columnMatched"; header: string; field: ImportField | null; today: string }
  | { type: "assistAnswered"; revision: number; answer: ImportAssist | null; today: string }
  | { type: "matchesAnswered"; revision: number; matches: ImportMatches };

export const NO_IMPORT: ImportDraft = { revision: 0, file: { at: "none" } };

function prepare(csv: string, today: string, manual: ManualImportMapping, assist: ColumnAssist) {
  return prepareContactImport(csv, {
    today,
    manual,
    assist: assist.at === "mapped" ? assist.answer : undefined,
  });
}

function isUseful(answer: ImportAssist | null): answer is ImportAssist {
  return (
    answer !== null &&
    (Object.keys(answer.headers).length > 0 || Object.keys(answer.levels).length > 0)
  );
}

export function importDraftReducer(draft: ImportDraft, event: ImportDraftEvent): ImportDraft {
  const { revision, file } = draft;
  switch (event.type) {
    case "chosen": {
      const { source } = event;
      return { revision: revision + 1, file: { at: "reading", name: source.name, source } };
    }
    case "read": {
      if (file.at !== "reading" || file.source !== event.source) return draft;
      const { csv, today } = event;
      const assist: ColumnAssist = { at: "none" };
      const prepared = prepare(csv, today, {}, assist);
      const { name } = file;
      return {
        revision,
        file: { at: "read", name, csv, manual: {}, assist, prepared, matches: null },
      };
    }
    case "refused":
      if (file.at !== "reading" || file.source !== event.source) return draft;
      return { revision, file: { at: "unreadable", name: file.name } };
    case "columnMatched": {
      if (file.at !== "read") return draft;
      const { [event.header]: _replaced, ...others } = file.manual;
      const manual = event.field ? { ...others, [event.header]: event.field } : others;
      const prepared = prepare(file.csv, event.today, manual, file.assist);
      return { revision: revision + 1, file: { ...file, manual, prepared, matches: null } };
    }
    case "assistAnswered": {
      if (file.at !== "read" || revision !== event.revision) return draft;
      if (!isUseful(event.answer))
        return { revision, file: { ...file, assist: { at: "nothing" } } };
      const assist: ColumnAssist = { at: "mapped", answer: event.answer };
      const prepared = prepare(file.csv, event.today, file.manual, assist);
      return { revision: revision + 1, file: { ...file, assist, prepared, matches: null } };
    }
    case "matchesAnswered":
      if (file.at !== "read" || revision !== event.revision) return draft;
      return { revision, file: { ...file, matches: event.matches } };
  }
}
