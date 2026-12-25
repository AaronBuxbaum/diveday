// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getActiveOfflineShellVersion } from "@/features/boarding/offline";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { OFFLINE_MANIFEST_SHELL_VERSION } from "@/lib/boarding/offline-manifests";
import { OfflineShellVersionBanner } from "./OfflineShellVersionBanner";

vi.mock("@/features/boarding/offline", () => ({
  getActiveOfflineShellVersion: vi.fn(),
}));

const t = offlineManifestTranslator("en-US");
const copy = {
  staleBanner: t("shared.offlineManifest.shellVersion.staleBanner"),
  updateBanner: t("shared.offlineManifest.shellVersion.updateBanner"),
  refreshButton: t("shared.offlineManifest.shellVersion.refreshButton"),
};

afterEach(() => {
  cleanup();
  // jsdom has no service worker; the update case below lends it one.
  Reflect.deleteProperty(navigator, "serviceWorker");
});

/** A stand-in for `navigator.serviceWorker`, controlled by `controller` (or nothing). */
function lendServiceWorker(controller: object | null) {
  const worker = Object.assign(new EventTarget(), { controller });
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: worker });
  return worker;
}

/** A worker taking control of the page, as `clients.claim()` makes one. */
function takeOver(worker: EventTarget & { controller: object | null }, next: object) {
  act(() => {
    worker.controller = next;
    worker.dispatchEvent(new Event("controllerchange"));
  });
}

/**
 * `controllerchange` also fires when the very first worker
 * takes control of a page that had none, which is a fresh install rather
 * than a newer version, and "A newer version is ready" said otherwise on a
 * phone's first visit. Only a change from one controller to another is an
 * update.
 */
describe("OfflineShellVersionBanner — what counts as an update", () => {
  it("says nothing when the first worker takes control", async () => {
    vi.mocked(getActiveOfflineShellVersion).mockResolvedValue(null);
    const worker = lendServiceWorker(null);
    render(<OfflineShellVersionBanner t={t} />);
    takeOver(worker, { scriptURL: "/manifest-sw.js?v=1" });
    await act(async () => {});
    expect(screen.queryByText(copy.updateBanner)).toBeNull();
  });

  it("announces the next worker after a first one took control in this session", async () => {
    vi.mocked(getActiveOfflineShellVersion).mockResolvedValue(null);
    const worker = lendServiceWorker(null);
    render(<OfflineShellVersionBanner t={t} />);
    takeOver(worker, { scriptURL: "/manifest-sw.js?v=1" });
    expect(screen.queryByText(copy.updateBanner)).toBeNull();
    takeOver(worker, { scriptURL: "/manifest-sw.js?v=2" });
    expect(await screen.findByText(copy.updateBanner)).toBeInTheDocument();
  });

  it("announces a worker replacing the one that controlled the page on load", async () => {
    vi.mocked(getActiveOfflineShellVersion).mockResolvedValue(null);
    const worker = lendServiceWorker({ scriptURL: "/manifest-sw.js?v=1" });
    render(<OfflineShellVersionBanner t={t} />);
    takeOver(worker, { scriptURL: "/manifest-sw.js?v=2" });
    expect(await screen.findByText(copy.updateBanner)).toBeInTheDocument();
  });
});

it("keeps the update offer when an older shell answers after it", async () => {
  const asked = Promise.withResolvers<string | null>();
  vi.mocked(getActiveOfflineShellVersion).mockReturnValue(asked.promise);
  const worker = lendServiceWorker({ scriptURL: "/manifest-sw.js?v=1" });
  render(<OfflineShellVersionBanner t={t} />);
  takeOver(worker, { scriptURL: "/manifest-sw.js?v=2" });
  await act(async () => asked.resolve("v0-older"));
  expect(screen.getByText(copy.updateBanner)).toBeInTheDocument();
  expect(screen.queryByText(copy.staleBanner)).toBeNull();
});

it("says nothing about a shell of this build", async () => {
  vi.mocked(getActiveOfflineShellVersion).mockResolvedValue(OFFLINE_MANIFEST_SHELL_VERSION);
  const { container } = render(<OfflineShellVersionBanner t={t} />);
  await act(async () => {});
  expect(container).toBeEmptyDOMElement();
});

it("warns of an older shell, and leaves quietly, in a browser with no service worker", async () => {
  vi.mocked(getActiveOfflineShellVersion).mockResolvedValue("v0-older");
  const { unmount } = render(<OfflineShellVersionBanner t={t} />);
  expect(await screen.findByText(copy.staleBanner)).toBeVisible();
  expect(unmount).not.toThrow();
});

it("stops listening once the banner is gone", async () => {
  vi.mocked(getActiveOfflineShellVersion).mockResolvedValue("v0-older");
  const worker = lendServiceWorker({ scriptURL: "/manifest-sw.js?v=1" });
  const remove = vi.spyOn(worker, "removeEventListener");
  const { container, unmount } = render(<OfflineShellVersionBanner t={t} />);
  unmount();
  await act(async () => {});
  expect(remove).toHaveBeenCalledWith("controllerchange", expect.any(Function));
  expect(container).toBeEmptyDOMElement();
});

/**
 * K-183: both banners sit at the top of the offline views, in the column the
 * dock copy's own notices and panels start their text on. As `rounded-lg … p-3`
 * boxes they started theirs 8px left of that edge (4px on a phone), a second
 * text edge above the first.
 */
describe("OfflineShellVersionBanner — the offline notices' own inset", () => {
  it("starts the stale-shell banner's text on the panels' inset", async () => {
    vi.mocked(getActiveOfflineShellVersion).mockResolvedValue("v0-older");
    render(<OfflineShellVersionBanner t={t} />);
    const banner = await screen.findByText(copy.staleBanner);
    expect(banner).toHaveClass("rounded-inset", "px-4", "py-3", "sm:px-5");
    expect(banner).not.toHaveClass("p-3");
    expect(banner).not.toHaveClass("rounded-lg");
  });

  it("starts the update banner's text on the panels' inset too", async () => {
    vi.mocked(getActiveOfflineShellVersion).mockResolvedValue(null);
    const worker = lendServiceWorker({ scriptURL: "/manifest-sw.js?v=old" });
    render(<OfflineShellVersionBanner t={t} />);
    takeOver(worker, { scriptURL: "/manifest-sw.js?v=new" });
    const banner = await screen.findByText(copy.updateBanner);
    expect(banner).toHaveClass("rounded-inset", "px-4", "py-3", "sm:px-5");
    expect(banner).not.toHaveClass("p-3");
    expect(banner).not.toHaveClass("rounded-lg");
    expect(screen.getByRole("button", { name: copy.refreshButton })).toBeInTheDocument();
  });
});
