import type { ReactElement } from "react";
import { Suspense } from "react";
import { describe, expect, it, vi } from "vitest";
import { MarketingFooterFallback } from "@/components/MarketingFooter";
import { GuideBodySkeleton } from "../_components/guide-skeleton";
import { GUIDE_SKELETON_LINES } from "../_components/guide-skeleton-lines";
import MigrationGuidePage from "./page";

/**
 * **A guide's URL data is read behind a `<Suspense>` boundary, never in the
 * page itself** (ADR 20260804-instant-navigation).
 *
 * With Partial Prefetching the App Shell is one artifact shared by every
 * guide. A page that awaited `params` at its top answered 200 until its cached
 * shell revalidated and then 500 (`NEXT_STATIC_GEN_BAILOUT`): the background
 * re-prerender had no boundary to postpone at. The failure shows only after
 * the default fifteen-minute revalidate, so no focused e2e spec reaches it.
 */

type Props = Record<string, unknown> & { children?: unknown };
type Element = ReactElement<Props>;
type Params = Promise<{ competitor: string }>;

const AsyncFunction = (async () => undefined).constructor;

function watchedParams() {
  const then = vi.fn();
  return { params: { then } as unknown as Params, then };
}

function shell(params: Params) {
  const page = MigrationGuidePage({ params }) as unknown as Element;
  const boundary = page.props.children as Element;
  return { page, boundary, route: boundary.props.children as Element };
}

describe("/switching/[competitor] page shell", () => {
  it("does not await params in the page function", () => {
    const { params, then } = watchedParams();
    expect(MigrationGuidePage).not.toBeInstanceOf(AsyncFunction);
    const page = MigrationGuidePage({ params }) as unknown;
    expect(page).not.toBeInstanceOf(Promise);
    expect((page as Element).type).toBe("div");
    expect(then).not.toHaveBeenCalled();
  });

  it("hands the params promise to a child inside a Suspense boundary", () => {
    const { params } = watchedParams();
    const { boundary, route } = shell(params);
    expect(boundary.type).toBe(Suspense);
    const fallback = boundary.props.fallback as Element;
    expect(fallback.props).toEqual({});
    const frame = (fallback.type as () => Element)();
    const painted = [frame.props.children].flat() as Element[];
    expect(painted.map((element) => element.type)).toEqual([
      GuideBodySkeleton,
      MarketingFooterFallback,
    ]);
    expect(painted[0]?.props.lines).toBe(GUIDE_SKELETON_LINES.eve);
    expect(Object.keys(route.props)).toEqual(["params"]);
    expect(route.props.params).toBe(params);
  });

  it("reads params only in the child", async () => {
    const { params, then } = watchedParams();
    const { route } = shell(params);
    expect(then).not.toHaveBeenCalled();
    expect(route.type).toBeInstanceOf(AsyncFunction);
    void (route.type as (props: { params: Params }) => Promise<unknown>)({ params });
    await vi.waitFor(() => expect(then).toHaveBeenCalledTimes(1));
  });
});
