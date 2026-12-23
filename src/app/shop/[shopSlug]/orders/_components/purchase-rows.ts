export type PurchaseRow = {
  id: number;
  kind: string;
  description: string;
  quantity: string;
  unitAmount: string;
};

function blankRow(id: number): PurchaseRow {
  return { id, kind: "merchandise", description: "", quantity: "1", unitAmount: "" };
}

export const ONE_BLANK_ROW: readonly PurchaseRow[] = [blankRow(0)];

export function nextRowId(rows: readonly PurchaseRow[]): number {
  return Math.max(-1, ...rows.map((row) => row.id)) + 1;
}

export type PurchaseRowsEvent =
  | { type: "added" }
  | { type: "removed"; id: number }
  | { type: "changed"; id: number; change: Partial<Omit<PurchaseRow, "id">> };

export function purchaseRowsReducer(
  rows: readonly PurchaseRow[],
  event: PurchaseRowsEvent,
): readonly PurchaseRow[] {
  switch (event.type) {
    case "added":
      return [...rows, blankRow(nextRowId(rows))];
    case "removed":
      return rows.filter((row) => row.id !== event.id);
    case "changed":
      return rows.map((row) => (row.id === event.id ? { ...row, ...event.change } : row));
  }
}

export function neighbourOf(rows: readonly PurchaseRow[], id: number): PurchaseRow | undefined {
  const index = rows.findIndex((row) => row.id === id);
  return rows[index + 1] ?? rows[index - 1];
}
