import type { previewAction } from "./computer-actions";

type Preview = Extract<Awaited<ReturnType<typeof previewAction>>, { ok: true }>["value"];

/** One reading of the chosen files, and what the desk has settled about it so far. */
export type ImportReview = {
  preview: Preview;
  selected: ReadonlySet<string>;
  reviewed: ReadonlySet<string>;
  offsets: Readonly<Record<string, string>>;
  confirmed: boolean;
  /** The same answers retried carry the same key, so nothing is imported twice. */
  requestKey: string;
  /** What the last commit of exactly these answers did. */
  result: { imported: number; skipped: number } | null;
};

export type ImportReviewEvent =
  | { type: "opened"; preview: Preview; requestKey: string }
  | { type: "selected"; key: string; on: boolean; requestKey: string }
  | { type: "reviewed"; key: string; on: boolean; requestKey: string }
  | { type: "offsetTyped"; key: string; offset: string; requestKey: string }
  | { type: "targetConfirmed"; on: boolean; requestKey: string }
  | { type: "committed"; result: { imported: number; skipped: number } }
  | { type: "closed" };

function marked(keys: ReadonlySet<string>, key: string, on: boolean): ReadonlySet<string> {
  const next = new Set(keys);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

/** Null while the desk is still choosing files. */
export function importReviewReducer(
  review: ImportReview | null,
  event: ImportReviewEvent,
): ImportReview | null {
  if (event.type === "opened") {
    const { preview, requestKey } = event;
    return {
      preview,
      selected: new Set(preview.dives.filter((dive) => !dive.duplicate).map((dive) => dive.key)),
      reviewed: new Set(),
      offsets: {},
      confirmed: false,
      requestKey,
      result: null,
    };
  }
  if (event.type === "closed" || review === null) return null;
  if (event.type === "committed") return { ...review, result: event.result };
  const changed = { ...review, requestKey: event.requestKey, result: null };
  switch (event.type) {
    case "selected":
      return { ...changed, selected: marked(review.selected, event.key, event.on) };
    case "reviewed":
      return { ...changed, reviewed: marked(review.reviewed, event.key, event.on) };
    case "offsetTyped":
      return {
        ...changed,
        offsets: { ...review.offsets, [event.key]: event.offset },
        reviewed: marked(review.reviewed, event.key, false),
      };
    case "targetConfirmed":
      return { ...changed, confirmed: event.on };
  }
}

export function readyToImport({ confirmed, selected, reviewed }: ImportReview): boolean {
  return confirmed && selected.size > 0 && [...selected].every((key) => reviewed.has(key));
}
