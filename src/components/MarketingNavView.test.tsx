// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { diverTranslator } from "@/i18n/messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";
import { SHOP_DOOR_COOKIE } from "@/lib/accounts/shop-door-cookie";
import { MarketingNavView } from "./MarketingNavView";

const diver = diverTranslator("en-US");

// harness-mock-ok: the nav is drawn where URL data is unavailable, and `@/test/client-navigation` always answers a path; only a throwing hook shows the nav never asks.
vi.mock("next/navigation", () => ({
  usePathname: () => {
    throw new Error("URL data is unavailable in the static navigation fallback");
  },
}));
function renderNav(props: Partial<Parameters<typeof MarketingNavView>[0]> = {}) {
  return render(
    <MarketingNavView locale={DEFAULT_DIVER_LOCALE} demoAction={() => {}} {...props} />,
  );
}
afterEach(() => {
  cleanup();
  document.cookie = `${SHOP_DOOR_COOKIE}=; max-age=0`;
});

describe("MarketingNavView", () => {
  it("keeps the server menu disabled until the resolved navigation hydrates", () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(
      <MarketingNavView locale={DEFAULT_DIVER_LOCALE} demoAction={() => {}} />,
    );
    expect(container.querySelector("button[aria-controls]")).toBeDisabled();
    renderNav();
    expect(screen.getByRole("button", { name: diver("nav.menu") })).toBeEnabled();
    expect(screen.getByRole("button", { name: diver("nav.menu") })).toHaveAttribute(
      "data-hydrated",
      "true",
    );
  });

  it("keeps a mounted placeholder menu disabled while preserving desktop destinations and demo", () => {
    renderNav({ pending: true });
    expect(screen.getByRole("button", { name: diver("nav.menu") })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Try the live demo" })).toBeEnabled();
    expect(screen.getByRole("link", { name: diver("nav.product"), hidden: true })).toHaveAttribute(
      "href",
      "/product",
    );
  });

  it("keeps demo access beside the mobile menu and discloses secondary links", () => {
    renderNav();
    expect(screen.getByRole("button", { name: "Try the live demo" })).toBeInTheDocument();
    const menu = screen.getByRole("button", { name: diver("nav.menu") });
    expect(menu).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menu);
    expect(menu).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: diver("nav.product") })).toHaveAttribute(
      "href",
      "/product",
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in");
  });

  it("dismisses with Escape and returns focus to the disclosure", () => {
    renderNav();
    const menu = screen.getByRole("button", { name: diver("nav.menu") });
    fireEvent.click(menu);
    screen.getByRole("link", { name: "Pricing" }).focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menu).toHaveFocus();
    expect(menu).toHaveAttribute("aria-expanded", "false");
  });

  it("dismisses on an outside pointer and when following a destination", () => {
    renderNav();
    const menu = screen.getByRole("button", { name: diver("nav.menu") });
    fireEvent.click(menu);
    fireEvent.pointerDown(document.body);
    expect(menu).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("link", { name: diver("nav.product") }));
    expect(menu).toHaveAttribute("aria-expanded", "false");
  });

  it("returns signed-in staff to their own shop without another demo or sign-in door", () => {
    document.cookie = `${SHOP_DOOR_COOKIE}=blue-mantis`;
    renderNav();
    expect(screen.getByRole("link", { name: diver("nav.goToShop") })).toHaveAttribute(
      "href",
      "/shop/blue-mantis",
    );
    fireEvent.click(screen.getByRole("button", { name: diver("nav.menu") }));
    expect(screen.queryByRole("link", { name: "Sign in" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try the live demo" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sign out/i })).not.toBeInTheDocument();
  });

  it("offers a hand-edited shop cookie nothing", () => {
    document.cookie = `${SHOP_DOOR_COOKIE}=//elsewhere.example`;
    renderNav();
    expect(screen.queryByRole("link", { name: diver("nav.goToShop") })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try the live demo" })).toBeInTheDocument();
  });

  it("speaks the reader's language in the menu and the demo door", () => {
    renderNav({ locale: "es-ES" });
    expect(screen.getByRole("button", { name: "Menú" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Probar la demo en vivo" })).toBeInTheDocument();
  });

  it("wears the one chrome bar, one row at every width", () => {
    const { container } = renderNav();
    const header = container.querySelector("header");
    expect(header).toHaveAttribute("data-chrome-bar");
    expect(header).toHaveClass("h-(--chrome-h)");
    expect(header?.querySelector("a[href='/']")).toBeInTheDocument();
  });
});
