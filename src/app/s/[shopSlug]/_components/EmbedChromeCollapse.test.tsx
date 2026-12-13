// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { diverTranslator } from "@/i18n/messages";
import { fileScopedShopContext } from "@/test/db";
import { findElements } from "@/test/jsx-inspect";
import { nextHeadersStub } from "@/test/next-headers";
import EmbeddedScheduleLoading from "../embed/calendar/loading";
import EmbeddedTripLoading from "../embed/trip/[id]/loading";
import { CHROME_PLACEHOLDER_ATTRIBUTE, EmbedChromeCollapse } from "./EmbedChromeCollapse";

afterEach(cleanup);

const ctx = fileScopedShopContext();

vi.mock("next/server", () => ({ connection: vi.fn(async () => undefined) }));
vi.mock("next/headers", () => nextHeadersStub());
vi.mock("@/db/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/db/client")>();
  return { ...actual, getDb: vi.fn(async () => ctx.db) };
});
vi.mock("@/features/platform/shops-cached", () => ({
  shopBySlugCached: vi.fn((slug: string) => getShopBySlug(ctx.db, slug)),
}));
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn() }));
vi.mock("@/app/actions/demo", () => ({
  dismissDemoStartsAction: vi.fn(),
  switchDemoRoleAction: vi.fn(),
}));
vi.mock("@/app/actions/set-locale", () => ({ setLocaleAction: vi.fn() }));

const { PublicShopChromePlaceholder } = await import("./PublicShopShell");
const { default: EmbeddedSchedulePage } = await import("../embed/calendar/page");
const { default: EmbeddedTripPage } = await import("../embed/trip/[id]/page");

/**
 * The layout's chrome bar as it stands in the static shell, beside a framed
 * segment's own render: the rule has to reach across from one to the other.
 * The real bar is `PublicShopShell.tsx`'s placeholder, rendered below.
 */
function barBeside(segment: ReactElement): HTMLElement {
  const { container } = render(
    <>
      <div {...{ [CHROME_PLACEHOLDER_ATTRIBUTE]: "" }} data-testid="bar" />
      {segment}
    </>,
  );
  const bar = container.querySelector<HTMLElement>('[data-testid="bar"]');
  if (!bar) throw new Error("the bar did not render");
  return bar;
}

/**
 * **A frame's static shell draws no chrome bar** (K-382). The layout holds
 * the header band's height above every public page, and a frame's real chrome
 * is nothing, so inside a frame that bar painted 57px above the skeleton and
 * then vanished, taking the whole frame up with it.
 */
describe("the framed segments' chrome collapse", () => {
  it("hides the bar it names, and nothing hides it without it", () => {
    expect(getComputedStyle(barBeside(<EmbedChromeCollapse />)).display).toBe("none");
    cleanup();
    expect(getComputedStyle(barBeside(<p>page</p>)).display).not.toBe("none");
  });

  it("names the bar the layout actually draws", () => {
    const placeholder = () => {
      const bar = document.querySelector<HTMLElement>(`[${CHROME_PLACEHOLDER_ATTRIBUTE}]`);
      if (!bar) throw new Error("the layout's bar did not render");
      return bar;
    };
    render(<PublicShopChromePlaceholder label={diverTranslator("en-US")} />);
    expect(placeholder()).toHaveClass("h-(--chrome-h)");
    expect(getComputedStyle(placeholder()).display).not.toBe("none");
    cleanup();
    render(
      <>
        <PublicShopChromePlaceholder label={diverTranslator("en-US")} />
        <EmbedChromeCollapse />
      </>,
    );
    expect(getComputedStyle(placeholder()).display).toBe("none");
  });

  it("is carried by both framed skeletons, from the static shell on", () => {
    for (const [name, skeleton] of [
      ["schedule", <EmbeddedScheduleLoading key="schedule" />],
      ["trip", <EmbeddedTripLoading key="trip" />],
    ] as const) {
      expect(getComputedStyle(barBeside(skeleton)).display, name).toBe("none");
      cleanup();
    }
  });

  it("is carried by both framed pages, so the bar cannot come back between the skeleton and the chrome", async () => {
    // The page body can land before the chrome does; when it replaces the
    // skeleton, the skeleton's rule goes with it.
    const params = { shopSlug: ctx.shop.slug };
    const pages = [
      [
        "schedule",
        await EmbeddedSchedulePage({
          params: Promise.resolve(params),
          searchParams: Promise.resolve({}),
        }),
      ],
      [
        "trip",
        await EmbeddedTripPage({
          params: Promise.resolve({ ...params, id: crypto.randomUUID() }),
          searchParams: Promise.resolve({}),
        }),
      ],
    ] as const;
    for (const [name, page] of pages) {
      expect(findElements(page, EmbedChromeCollapse), name).toHaveLength(1);
    }
  });
});
