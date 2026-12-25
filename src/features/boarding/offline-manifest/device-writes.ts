export type BusyRow = "booking" | "checklistItem" | "arrival";

/** The taps being written to this phone now. Each kind of row has its own key, so one never disables another. */
export type DeviceWrites = {
  busy: Readonly<Record<BusyRow, string | null>>;
  active: number;
};

export type DeviceWriteEvent = { type: "started" | "finished"; row: BusyRow; id: string };

export const NO_DEVICE_WRITES: DeviceWrites = {
  busy: { booking: null, checklistItem: null, arrival: null },
  active: 0,
};

/** A finished write frees its own row only: a row tapped after it stays busy. */
export function deviceWritesReducer(
  state: DeviceWrites,
  { type, row, id }: DeviceWriteEvent,
): DeviceWrites {
  if (type === "started") {
    return { busy: { ...state.busy, [row]: id }, active: state.active + 1 };
  }
  const busy = state.busy[row] === id ? { ...state.busy, [row]: null } : state.busy;
  return { busy, active: state.active - 1 };
}
