import { expect, it } from "vitest";
import { type StoreReading, type StoreReadingEvent, storeReadingReducer } from "./store-reading";

it.each<[StoreReading, StoreReadingEvent, StoreReading]>([
  ["unopened", "opened", "read"],
  ["failed", "opened", "read"],
  ["unopened", "failed", "failed"],
  ["read", "failed", "failed"],
  ["unopened", "retrying", "unopened"],
  ["read", "retrying", "read"],
  ["failed", "retrying", "read"],
  ["unopened", "settled", "read"],
  ["read", "settled", "read"],
  ["failed", "settled", "failed"],
])("a store %s, once %s, is %s", (before, event, after) => {
  expect(storeReadingReducer(before, event)).toBe(after);
});
