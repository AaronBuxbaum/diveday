// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetForTests as resetManifestRereadForTests } from "@/components/manifest-stale-generation";
import { ManifestRosterFreshness } from "./ManifestRosterFreshness";
import { manifestHistoryCookieName, readManifestHistoryCookie } from "./manifest-history-cookie";

const router = { refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const copy = { unconfirmed: "Guest list may be out of date", confirmed: "Guest list checked" };

function freshness(token?: string) {
  return (
    <ManifestRosterFreshness
      historyScope="scope-one"
      readCompletedAt={1_794_581_040_000}
      readCompletedLabel="read completed"
      tripId="trip-1"
      renderId="first"
      renderToken={token}
      renderProof={token ? "proof" : undefined}
      copy={copy}
    />
  );
}

function hydrateWithPage(ui = freshness()) {
  const container = document.createElement("div");
  container.innerHTML = renderToString(ui);
  document.body.appendChild(container);
  return render(ui, { container, hydrate: true });
}

function setOnline(online: boolean) {
  Object.defineProperty(navigator, "onLine", { configurable: true, value: online });
}

const line = () => document.querySelector("[data-roster-freshness]");
const answeredToken = () => readManifestHistoryCookie(document.cookie, "trip-1") ?? undefined;

beforeEach(() => {
  router.refresh.mockClear();
  // biome-ignore lint/suspicious/noDocumentCookie: exercise the real cookie-backed challenge.
  document.cookie = `${manifestHistoryCookieName("trip-1")}=; Path=/; Max-Age=0`;
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  setOnline(true);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  resetManifestRereadForTests();
});

it("holds the warning back on a healthy load until the first check answers", async () => {
  const page = hydrateWithPage();
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
  expect(screen.queryByText(copy.unconfirmed)).toBeNull();
  expect(line()).toHaveAttribute("data-roster-freshness", "checking");

  page.rerender(freshness(answeredToken()));
  await waitFor(() => expect(screen.getByText(copy.confirmed)).toBeVisible());
  expect(screen.queryByText(copy.unconfirmed)).toBeNull();
});

it("draws the warning into the page itself, held by the stylesheet, for a page that never wakes", () => {
  const container = document.createElement("div");
  container.innerHTML = renderToString(freshness());

  const held = container.querySelector(".roster-warning-held");
  expect(held).toHaveTextContent(copy.unconfirmed);
  expect(container.querySelector("[data-roster-freshness]")).toHaveAttribute(
    "data-roster-freshness",
    "checking",
  );
});

it("says the warning once the first check is refused", async () => {
  vi.mocked(fetch).mockResolvedValue(new Response("sign in", { status: 401 }));
  const page = hydrateWithPage();
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
  page.rerender(freshness(answeredToken()));
  await waitFor(() => expect(screen.getByText(copy.unconfirmed)).toBeVisible());
  expect(line()).toHaveAttribute("data-roster-freshness", "unconfirmed");
});

it("says the warning at once on a load with no signal", () => {
  setOnline(false);
  hydrateWithPage();
  expect(screen.getByText(copy.unconfirmed)).toBeVisible();
  expect(line()).toHaveAttribute("data-roster-freshness", "unconfirmed");
});

it("says the warning when the signal drops before the first answer", async () => {
  hydrateWithPage();
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
  setOnline(false);
  act(() => window.dispatchEvent(new Event("offline")));
  expect(screen.getByText(copy.unconfirmed)).toBeVisible();
});

it("says the warning when the first check never answers by its deadline", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  hydrateWithPage();
  expect(line()).toHaveAttribute("data-roster-freshness", "checking");
  await act(async () => vi.advanceTimersByTime(10_000));
  expect(screen.getByText(copy.unconfirmed)).toBeVisible();
});

it("keeps the warning on rows a client navigation drew, until they are checked", async () => {
  render(freshness());
  await waitFor(() => expect(router.refresh).toHaveBeenCalledTimes(1));
  expect(screen.getByText(copy.unconfirmed)).toBeVisible();
});
