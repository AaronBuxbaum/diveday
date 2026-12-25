import { afterEach, expect, it, vi } from "vitest";
import { extensionFailure } from "./cert-check-extension";

afterEach(() => {
  vi.doUnmock("./page-shape");
  vi.resetModules();
});

it("loads the shape reader only for a reply that carries a shape", async () => {
  const loaded = vi.fn();
  vi.doMock("./page-shape", () => {
    loaded();
    return { parsePageShape: () => null };
  });
  await extensionFailure({ reason: "captcha" });
  expect(loaded).not.toHaveBeenCalled();
  await extensionFailure({ reason: "captcha", pageShape: {} });
  expect(loaded).toHaveBeenCalledOnce();
});

it("keeps the reason when the shape reader cannot be fetched", async () => {
  vi.doMock("./page-shape", () => {
    throw new Error("offline");
  });
  expect(await extensionFailure({ reason: "captcha", pageShape: {} })).toEqual({
    ok: false,
    reason: "captcha",
  });
});
