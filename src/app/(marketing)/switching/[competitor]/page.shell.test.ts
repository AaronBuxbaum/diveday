import { Suspense } from "react";
import { describe, expect, it, vi } from "vitest";
import { MarketingFooterFallback } from "@/components/MarketingFooter";
import { anElement, callComponent, childElements } from "@/test/element-of";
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

type Params = Promise<{ competitor: string }>;

const AsyncFunction = (async () => undefined).constructor;

function watchedParams() {
  const then = vi.fn();
  const params: Params = Object.assign(new Promise<never>(() => {}), { then, constructor: Object });
  return { params, then };
}

function shell(params: Params) {
  const page = anElement(MigrationGuidePage({ params }));
  const boundary = anElement(page.props.children);
  return { page, boundary, route: anElement(boundary.props.children) };
}

describe("/switching/[competitor] page shell", () => {
  it("does not await params in the page function", () => {
    const { params, then } = watchedParams();
    expect(MigrationGuidePage).not.toBeInstanceOf(AsyncFunction);
    const page: unknown = MigrationGuidePage({ params });
    expect(page).not.toBeInstanceOf(Promise);
    expect(anElement(page).type).toBe("div");
    expect(then).not.toHaveBeenCalled();
  });

  it("hands the params promise to a child inside a Suspense boundary", () => {
    const { params } = watchedParams();
    const { boundary, route } = shell(params);
    expect(boundary.type).toBe(Suspense);
    const fallback = anElement(boundary.props.fallback);
    expect(fallback.props).toEqual({});
    const frame = anElement(callComponent(fallback));
    const painted = childElements(frame);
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
    void callComponent(route);
    await vi.waitFor(() => expect(then).toHaveBeenCalledTimes(1));
  });
});
