"use client";

import { type RefObject, useEffect, useEffectEvent, useRef } from "react";

function parsedRows<Row>(json: string, isRow: (value: unknown) => value is Row): Row[] | null {
  try {
    const saved: unknown = JSON.parse(json);
    return Array.isArray(saved) && saved.every(isRow) ? saved : null;
  } catch {
    return null;
  }
}

/**
 * **Puts a repeating editor's rows back from an unsaved draft**, once it is on screen, so the
 * server and the first client render agree. Such an editor holds its rows in state and posts one
 * hidden JSON field, so a draft cannot be restored by assigning to a box. The returned ref goes on
 * that hidden field, which says `input` when rows came back. A draft that is unreadable, or that
 * matches `stored`, changes nothing.
 */
export function useDraftRows<Row>({
  storageKey,
  stored,
  readDraft,
  isRow,
  toJson,
  onRestore,
}: {
  storageKey: string;
  stored: readonly Row[];
  readDraft: (storageKey: string) => string | null;
  isRow: (value: unknown) => value is Row;
  /** The rows as the hidden field posts them. */
  toJson: (rows: readonly Row[]) => string;
  onRestore: (rows: Row[]) => void;
}): RefObject<HTMLInputElement | null> {
  const hidden = useRef<HTMLInputElement>(null);
  const restore = useEffectEvent((key: string, rows: readonly Row[]) => {
    const draft = readDraft(key);
    if (!draft || draft === toJson(rows)) return;
    const saved = parsedRows(draft, isRow);
    if (!saved) return;
    onRestore(saved);
    hidden.current?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  useEffect(() => restore(storageKey, stored), [storageKey, stored]);
  return hidden;
}
