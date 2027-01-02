// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CALL_URL } from "@/lib/reports/funnel";
import { navigateTo } from "@/test/client-navigation";
import { SiteVisits } from "./site-visits-client";

const sendBeacon = vi.fn<(url: string, body: Blob) => boolean>(() => true);

async function sent() {
  return Promise.all(sendBeacon.mock.calls.map(async ([, body]) => JSON.parse(await body.text())));
}

beforeEach(() => {
  sendBeacon.mockClear();
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone)", webdriver: false, sendBeacon });
  window.history.replaceState(null, "", "/pricing?utm_source=email&utm_campaign=december");
  navigateTo("/pricing");
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("says where the visitor came from once, then only which page", async () => {
  const view = render(<SiteVisits />);
  navigateTo("/product");
  view.rerender(<SiteVisits />);
  const [arrival, next] = await sent();
  expect(arrival).toMatchObject({
    kind: "view",
    path: "/pricing",
    arrival: { utmSource: "email", utmCampaign: "december" },
  });
  expect(next).toMatchObject({ kind: "view", path: "/product" });
  expect(next).not.toHaveProperty("arrival");
});

it("never sends the token of a link that works as a key", async () => {
  navigateTo("/waivers/a-live-token");
  render(<SiteVisits />);
  expect(await sent()).toEqual([expect.objectContaining({ path: "/waivers/[token]" })]);
});

it("counts a tap on the call and email links", async () => {
  render(
    <>
      <SiteVisits />
      <a href={CALL_URL}>Call</a>
      <a href="mailto:aaron@dive.day">Email</a>
      <a href="mailto:shop@example.com">Shop</a>
    </>,
  );
  for (const link of document.querySelectorAll("a")) {
    link.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  }
  expect((await sent()).map(({ kind }) => kind)).toEqual(["view", "call", "email"]);
});

it("sends nothing from a browser a program is driving", () => {
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0", webdriver: true, sendBeacon });
  render(<SiteVisits />);
  expect(sendBeacon).not.toHaveBeenCalled();
});
