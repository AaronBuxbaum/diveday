// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { REFUSED_SHOP_SLUG_HEADER } from "@/lib/public-site/embed-routes";
import { findElements } from "@/test/jsx-inspect";
import { nextHeadersStub } from "@/test/next-headers";
import { PublicShopMainContent } from "./PublicShopMainContent";

vi.mock("next/headers", () =>
  nextHeadersStub({ headers: { [REFUSED_SHOP_SLUG_HEADER]: "blue-mantis" } }),
);
vi.mock("@/db/accounts/auth", () => ({ auth: vi.fn() }));
vi.mock("@/app/actions/demo", () => ({
  dismissDemoStartsAction: vi.fn(),
  switchDemoRoleAction: vi.fn(),
}));
vi.mock("@/app/actions/set-locale", () => ({ setLocaleAction: vi.fn() }));
vi.mock("@/app/actions/divers", () => ({ createDiverFromSearchAction: vi.fn() }));

const { default: PublicShopLayout } = await import("../layout");
const { default: NotFound } = await import("../../../not-found");

afterEach(cleanup);

async function unwrapped(element: ReactElement<{ children?: ReactElement }>) {
  const inner = element.props.children as ReactElement<object>;
  const framed = (await (
    inner.type as () => Promise<ReactElement<object>>
  )()) as ReactElement<object>;
  return (framed.type as (props: object) => ReactElement)(framed.props);
}

function idsIn(node: unknown, found: string[] = []): string[] {
  if (node === null || typeof node !== "object") return found;
  if (Array.isArray(node)) {
    for (const child of node) idsIn(child, found);
    return found;
  }
  if ("props" in node) {
    const element = node as ReactElement<{ id?: unknown; children?: unknown }>;
    if (typeof element.props?.id === "string") found.push(element.props.id);
    idsIn(element.props?.children, found);
  }
  return found;
}

/**
 * **The shop's main region is a column, so a page inside it can fill it.**
 *
 * The body is a flex column and this region takes its spare height
 * (`flex-1`), but it was a block box: a page's own `flex-1` did nothing inside
 * it, and a page that asks to centre itself in the space between the shop's
 * header and footer centred within its own height instead. The pixel probe
 * measured the shop's 404 70px under the header and 407px over the footer at
 * 1280. The root layout's `#main-content` is the same column one level up.
 */
describe("the public shop's main region", () => {
  it("is a flex column that fills the height the page frame leaves", () => {
    const { container } = render(
      <PublicShopMainContent>
        <main>page</main>
      </PublicShopMainContent>,
    );
    const region = container.firstElementChild;
    expect(region).toHaveAttribute("id", "public-shop-main-content");
    expect(region).toHaveAttribute("tabindex", "-1");
    expect(region).toHaveClass("flex", "flex-1", "flex-col", "outline-none");
  });

  /**
   * Two files frame a shop's page: the segment layout, and the root 404 that
   * composes the same frame for a dead link the edge refused. The region was
   * spelled in each, which is how a fix to one would have missed the other.
   */
  it("is spelled once, and both frames render it", async () => {
    const frames = [
      [
        "layout",
        PublicShopLayout({
          children: <main>page</main>,
          params: Promise.resolve({ shopSlug: "blue-mantis" }),
        }),
      ],
      ["not-found", await unwrapped(NotFound())],
    ] as const;
    for (const [name, frame] of frames) {
      expect(findElements(frame, PublicShopMainContent), name).toHaveLength(1);
      expect(idsIn(frame), name).not.toContain("public-shop-main-content");
    }
  });
});
