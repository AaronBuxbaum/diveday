import { z } from "zod";
import { CARD_KINDS } from "@/lib/certifications/card-kinds";
import { isUuid } from "@/lib/platform/uuid";

/**
 * Take-it-back is a declared property: the undo kinds and their id-only payloads, as `held-sends.ts` declares its kinds. A note is named by id, never its words: an offer is a typeable URL.
 * The landing carries `undoParams(offer)`; `readUndoOffer` reads it back; `undoAction` dispatches through a registry typed over `UNDO_KINDS`, so a kind with no inverse fails to compile. Each inverse calls the `src/db` restore that re-checks.
 * Every field is untrusted: strict schemas, uuids, and the removal's own live gate.
 */
const UNDO_KINDS = [
  "diver-card",
  "diver-note",
  "diver-removal",
  "trip-conservation",
  "course-teaching-note",
] as const;
export type UndoKind = (typeof UNDO_KINDS)[number];

const UNDO_REMOVAL_FROM = ["record", "roster"] as const;

/** Any uuid `isUuid` accepts, not only the RFC versions `z.uuid()` knows. */
const id = () => z.string().refine(isUuid);
const person = id();
const revision = () =>
  z
    .string()
    .regex(/^[1-9][0-9]*$/)
    .refine((value) => Number.isSafeInteger(Number(value)) && Number(value) <= 2_147_483_647);

const UNDO_PAYLOADS = {
  "trip-conservation": z.strictObject({
    undo: z.literal("trip-conservation"),
    undoTrip: id(),
    undoRecord: id(),
    undoRevision: revision(),
  }),
  "course-teaching-note": z.strictObject({
    undo: z.literal("course-teaching-note"),
    undoTrip: id(),
    undoRevision: revision(),
  }),
  "diver-card": z.strictObject({
    undo: z.literal("diver-card"),
    undoPerson: person,
    undoCard: id(),
    cardType: z.enum(CARD_KINDS),
  }),
  "diver-note": z.strictObject({
    undo: z.literal("diver-note"),
    undoPerson: person,
    undoNote: id(),
  }),
  "diver-removal": z.strictObject({
    undo: z.literal("diver-removal"),
    undoPerson: person,
    undoFrom: z.enum(UNDO_REMOVAL_FROM),
  }),
} as const satisfies { [K in UndoKind]: z.ZodType<{ undo: K }> };

const undoOffer = z.discriminatedUnion("undo", [
  UNDO_PAYLOADS["diver-card"],
  UNDO_PAYLOADS["diver-note"],
  UNDO_PAYLOADS["diver-removal"],
  UNDO_PAYLOADS["trip-conservation"],
  UNDO_PAYLOADS["course-teaching-note"],
]);

export type UndoOffer = z.infer<typeof undoOffer>;
export type UndoOfferOf<K extends UndoKind> = Extract<UndoOffer, { undo: K }>;

export const UNDO_PARAMS = [
  "undo",
  "undoPerson",
  "undoCard",
  "cardType",
  "undoNote",
  "undoFrom",
  "undoTrip",
  "undoRecord",
  "undoRevision",
];

/** `undefined` when the reader would refuse it. Never throws: the removal already committed and still lands on its notice. */
export function undoParams(offer: UndoOffer): Record<string, string> | undefined {
  const parsed = undoOffer.safeParse(offer);
  return parsed.success ? { ...parsed.data } : undefined;
}

/** Reads only the offer's params, so a page passes all `searchParams`; a value given twice is no offer. */
export function readUndoOffer(
  params: Record<string, string | string[] | FormDataEntryValue | FormDataEntryValue[] | undefined>,
): UndoOffer | null {
  const fields: Record<string, unknown> = {};
  for (const name of UNDO_PARAMS) {
    if (params[name] !== undefined) fields[name] = params[name];
  }
  const parsed = undoOffer.safeParse(fields);
  return parsed.success ? parsed.data : null;
}
