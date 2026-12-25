import { expect, it, vi } from "vitest";
import { offlineStoragePersistence } from "@/features/boarding/offline";
import { storageRefusal } from "./storage-refusal";

vi.mock("@/features/boarding/offline", () => ({ offlineStoragePersistence: vi.fn() }));

const persistence = vi.mocked(offlineStoragePersistence);
const settle = () => new Promise((resolve) => setImmediate(resolve));

it("claims no refusal until the device has answered, then says so", async () => {
  persistence.mockResolvedValue("refused");
  const refusal = storageRefusal();
  const onChange = vi.fn();
  refusal.subscribe(onChange);
  expect(refusal.refused()).toBe(false);
  await settle();
  expect(refusal.refused()).toBe(true);
  expect(onChange).toHaveBeenCalledTimes(1);
});

it("claims no refusal when the device agreed or cannot say", async () => {
  persistence.mockResolvedValueOnce("granted").mockRejectedValueOnce(new Error("unreadable"));
  const refusal = storageRefusal();
  refusal.subscribe(() => {});
  refusal.subscribe(() => {});
  await settle();
  expect(refusal.refused()).toBe(false);
});

it("tells nobody once the screen has left", async () => {
  persistence.mockResolvedValue("refused");
  const onChange = vi.fn();
  storageRefusal().subscribe(onChange)();
  await settle();
  expect(onChange).not.toHaveBeenCalled();
});
