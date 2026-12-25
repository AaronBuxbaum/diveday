/**
 * Whether this phone's store has been looked at. `unopened` until it has: no branch may claim "nothing
 * saved" before looking. `failed` is a copy that may exist and did not open: never "nothing saved" either.
 */
export type StoreReading = "unopened" | "read" | "failed";

/** `retrying` takes back a failure while the store is read again; `settled` ends the opening and keeps it. */
export type StoreReadingEvent = "opened" | "failed" | "retrying" | "settled";

export function storeReadingReducer(state: StoreReading, event: StoreReadingEvent): StoreReading {
  switch (event) {
    case "opened":
      return "read";
    case "failed":
      return "failed";
    case "retrying":
      return state === "failed" ? "read" : state;
    case "settled":
      return state === "unopened" ? "read" : state;
  }
}
