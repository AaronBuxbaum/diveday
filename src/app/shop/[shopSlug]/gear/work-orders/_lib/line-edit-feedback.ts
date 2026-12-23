import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import { uuidParam } from "@/lib/platform/uuid";

export const LINE_EDIT_REFUSAL_FIELDS = {
  "invalid-amount": "unitAmount",
  "invalid-quantity": "quantity",
  "empty-description": "description",
} as const;
type LineEditNotice = keyof typeof LINE_EDIT_REFUSAL_FIELDS | "line-saved";
export type LineEditFeedback = { lineId: string; notice: LineEditNotice };

/** A query marker may open only an existing line on the ticket the desk is reading. */
export function lineEditFeedback(
  notice: string | undefined,
  form: string | undefined,
  rawLineId: string | undefined,
  lines: readonly { id: string }[],
  readOnly = false,
): LineEditFeedback | undefined {
  const lineId = uuidParam(rawLineId);
  if (readOnly || form !== "line-edit" || !lineId || !lines.some((line) => line.id === lineId))
    return undefined;
  if (notice === "line-saved") return { lineId, notice };
  if (isOneOf(keysOf(LINE_EDIT_REFUSAL_FIELDS), notice)) return { lineId, notice };
  return undefined;
}
