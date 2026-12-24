// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-next-server";
import "@/test/fake-i18n-request";
import { getDb } from "@/db/client";
import { NotFound } from "@/test/harness";
import { EMPTY_DB } from "@/test/sentinel-db";

/**
 * **A shop with nothing on sale answers the URL**. `/s/<shop>/packages` used to be a 404 whenever
 * no package was on sale, so a link a diver was sent, or one that just sold out, read as broken.
 */

vi.mock("@/features/platform/shops-cached", () => ({
  shopBySlugCached: vi.fn(async (slug: string) =>
    slug === "blue-mantis"
      ? {
          id: "shop-1",
          slug: "blue-mantis",
          name: "Blue Mantis Divers",
          defaultLocale: "en-US",
          timezone: "America/New_York",
          currency: "usd",
          searchListingOptOutAt: null,
          divePackagesEnabled: true,
          contactEmail: "hello@bluemantis.example",
          contactPhone: null,
        }
      : slug === "no-packages"
        ? { id: "shop-2", slug: "no-packages", defaultLocale: "en-US", divePackagesEnabled: false }
        : null,
  ),
}));
vi.mock("@/db/money/dive-packages", () => ({
  listPackagesOnSale: vi.fn(async () => []),
  singleDivePriceOnSale: vi.fn(async () => null),
}));
vi.mock("@/db/money/stripe-accounts", () => ({
  shopStripeAccountForRender: vi.fn(async () => ({ id: "acct" })),
  canAcceptPayments: vi.fn((account: unknown) => account !== null),
  checkoutMode: vi.fn(() => true),
}));

vi.mock("./actions", () => ({ buyPackageAction: vi.fn() }));

import { listPackagesOnSale, singleDivePriceOnSale } from "@/db/money/dive-packages";
import { checkoutMode, shopStripeAccountForRender } from "@/db/money/stripe-accounts";
import { diverTranslator } from "@/i18n/messages";
import { default as PublicPackagesPage } from "./page";

const diver = diverTranslator("en-US");

type PackageOnSale = Awaited<ReturnType<typeof listPackagesOnSale>>[number];

const card: PackageOnSale = {
  id: "pkg-1",
  shopId: "shop-1",
  name: "Five-dive card",
  priceCents: 40_000,
  diveCount: 5,
  scope: "fun_dives",
  validUntil: null,
  deletedAt: null,
  createdByPersonId: null,
  createdAt: new Date("2026-06-01T12:00:00Z"),
};

afterEach(cleanup);

describe("the public packages page with nothing on sale", () => {
  it("says so quietly and opens a door to the schedule", async () => {
    render(await PublicPackagesPage({ params: Promise.resolve({ shopSlug: "blue-mantis" }) }));
    expect(screen.getByRole("heading", { name: diver("packages.none") })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: diver("common.backToSchedule") })).toHaveAttribute(
      "href",
      "/s/blue-mantis",
    );
  });

  it("is still a 404 for a shop that does not exist", async () => {
    await expect(
      PublicPackagesPage({ params: Promise.resolve({ shopSlug: "nobody" }) }),
    ).rejects.toThrow(NotFound);
  });

  it("is a 404 for a shop that switched dive packages off", async () => {
    await expect(
      PublicPackagesPage({ params: Promise.resolve({ shopSlug: "no-packages" }) }),
    ).rejects.toThrow(NotFound);
  });
});

/**
 * **The page says what a package is**: what it is under the title, whether courses count, and
 * whether it runs out, said either way.
 */
describe("the public packages page with a package on sale", () => {
  async function renderOnSale(rows: PackageOnSale[]) {
    vi.mocked(listPackagesOnSale).mockResolvedValueOnce(rows);
    render(await PublicPackagesPage({ params: Promise.resolve({ shopSlug: "blue-mantis" }) }));
  }

  it("says what a package is, that courses are not included, and that it never runs out", async () => {
    await renderOnSale([card]);

    // One card, so what it covers is true of every card: said once, in the intro.
    expect(
      screen.getByText("Pay once, then book the dives as you go. Courses not included."),
    ).toBeInTheDocument();
    expect(document.body.textContent).toContain("No expiry date");
    // A dive is a tank, said where the money is decided (H-20261014-package-dive-is-a).
    expect(document.body.textContent).toContain(
      "One dive is one tank, so a two-tank trip uses two",
    );
  });

  it("names the use-by date and courses when the shop sold them that way", async () => {
    await renderOnSale([{ ...card, scope: "all", validUntil: "2026-12-31" }]);

    expect(document.body.textContent).toContain("Courses included");
    expect(document.body.textContent).toMatch(/Use by Dec\s31,\s2026/);
    expect(document.body.textContent).not.toContain("No expiry date");
  });

  /**
   * The card lists its facts one a line, and a
   * fact true of every card is said once, in the intro, never on each card.
   */
  it("lists each card's facts and lifts the shared scope into the intro", async () => {
    await renderOnSale([card, { ...card, id: "pkg-2", name: "Ten-dive card", diveCount: 10 }]);

    // One line per fact, inside the pill's label (phrasing content only).
    const facts = screen.getByText("5 dives").parentElement;
    expect([...(facts?.children ?? [])].map((i) => i.textContent)).toEqual([
      "5 dives",
      "$80 a dive",
      "No expiry date",
    ]);
    expect(screen.getByText("10 dives")).toBeInTheDocument();
    expect(document.body.textContent?.match(/Courses not included/g)).toHaveLength(1);
    expect(document.body.textContent?.match(/One dive is one tank/g)).toHaveLength(1);
    const group = screen.getByRole("group", { name: "Dive packages" });
    expect(group).toHaveAccessibleDescription(
      /Courses not included.*One dive is one tank, so a two-tank trip uses two/,
    );
  });

  it("keeps the scope on each card when the cards differ", async () => {
    await renderOnSale([card, { ...card, id: "pkg-2", scope: "all" }]);

    expect(screen.getByText(diver("packages.intro"))).toBeInTheDocument();
    expect(screen.getByText(diver("packages.scopeFunDives"))).toBeInTheDocument();
    expect(screen.getByText(diver("packages.scopeAll"))).toBeInTheDocument();
  });

  /**
   * **A package says what it saves**, computed from what the shop's own departures charge a tank
   * and never typed; with nothing to compare against, or nothing saved, it says nothing.
   */
  it("says what each card saves against the same dives bought singly", async () => {
    vi.mocked(singleDivePriceOnSale).mockResolvedValueOnce(4750);
    await renderOnSale([{ ...card, priceCents: 20_000 }]);

    const facts = screen.getByText("5 dives").parentElement;
    expect([...(facts?.children ?? [])].map((i) => i.textContent)).toEqual([
      "5 dives",
      "$40 a dive",
      "Saves $37.50 against 5 single dives",
      "No expiry date",
    ]);
  });

  it("says nothing about saving when no departure is priced to compare with", async () => {
    vi.mocked(singleDivePriceOnSale).mockResolvedValueOnce(null);
    await renderOnSale([{ ...card, priceCents: 20_000 }]);

    expect(screen.getByText("$40 a dive")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Saves");
  });

  it("says nothing about saving when the card costs more than single dives", async () => {
    vi.mocked(singleDivePriceOnSale).mockResolvedValueOnce(4750);
    await renderOnSale([card]);

    expect(screen.getByText("$80 a dive")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("Saves");
  });
});

/**
 * **No Buy form the shop cannot take money for** (diver-public-05): without a
 * connected account, the packages read as a price list and the diver is told
 * how to buy one, before they type anything.
 */
describe("the public packages page when the shop cannot take a card online", () => {
  it("lists the packages with a way to ask, and no form", async () => {
    vi.mocked(shopStripeAccountForRender).mockResolvedValueOnce(null);
    vi.mocked(listPackagesOnSale).mockResolvedValueOnce([card]);
    render(await PublicPackagesPage({ params: Promise.resolve({ shopSlug: "blue-mantis" }) }));

    expect(screen.getByText("Five-dive card")).toBeInTheDocument();
    expect(screen.getByText("$400")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Buy/ })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.body.textContent).toContain("Blue Mantis Divers sells these directly for now");
    expect(screen.getByRole("link", { name: "hello@bluemantis.example" })).toHaveAttribute(
      "href",
      "mailto:hello@bluemantis.example",
    );
  });

  it("names the test card on the demo's test-mode account, and nowhere else", async () => {
    vi.mocked(listPackagesOnSale).mockResolvedValueOnce([card]).mockResolvedValueOnce([card]);
    const page = () => PublicPackagesPage({ params: Promise.resolve({ shopSlug: "blue-mantis" }) });
    const { unmount } = render(await page());
    expect(screen.queryByText(/4242/)).toBeNull();
    unmount();
    vi.mocked(checkoutMode).mockReturnValueOnce("test-mode");
    render(await page());
    expect(screen.getByText(/4242 4242 4242 4242/)).toBeInTheDocument();
  });

  it("offers the Buy form when the shop can take a card", async () => {
    vi.mocked(listPackagesOnSale).mockResolvedValueOnce([card]);
    render(await PublicPackagesPage({ params: Promise.resolve({ shopSlug: "blue-mantis" }) }));
    expect(screen.getByRole("button", { name: "Buy for $400" })).toBeInTheDocument();
  });
});

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(EMPTY_DB);
});
