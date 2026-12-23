function passes<P, K extends keyof P>(
  checks: { [Q in K]?: (value: P[Q]) => boolean },
  route: P,
  segment: K,
): boolean {
  const valid = checks[segment];
  return !valid || valid(route[segment]);
}

import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  requireShopSurface,
  type ShopSurface,
  type ShopSurfaceGate,
  type ShopSurfaceOptions,
} from "@/features/accounts/session";
import { keysOf } from "@/lib/platform/typed-record";
import { uuidParam } from "@/lib/platform/uuid";

type ShopRouteParams = { shopSlug: string };

type SearchParams = Record<string, string | string[] | undefined>;

export type UuidSegment<P> = {
  [K in keyof P]: K extends "id" | `${string}Id` ? K : never;
}[keyof P];

export type StaffPageBodyProps<
  P extends ShopRouteParams = ShopRouteParams,
  S extends object = SearchParams,
> = {
  surface: ShopSurface;
  params: P;
  searchParams: Partial<S>;
};

export type StaffPageBody<P extends ShopRouteParams, S extends object> = (
  props: StaffPageBodyProps<P, S>,
) => ReactNode | Promise<ReactNode>;

type RowSegments<P> = [UuidSegment<P>] extends [never]
  ? { uuids?: never }
  : { uuids: readonly UuidSegment<P>[] };

type Refusal = Extract<ShopSurfaceOptions, { allow: ShopSurfaceGate }>["refusal"];

type RouteGate<P> =
  | ShopSurfaceOptions
  | { allow: ShopSurfaceGate; refusal: (params: P) => Refusal };

type SegmentChecks<P> = {
  segments?: { [K in Exclude<keyof P, "shopSlug">]?: (value: P[K]) => boolean };
};

export type StaffPageDeclaration<P> = RouteGate<P> & RowSegments<P> & SegmentChecks<P>;

function gateFor<P>(gate: RouteGate<P>, route: P): ShopSurfaceOptions {
  if (typeof gate.refusal !== "function") return gate;
  return { allow: gate.allow, refusal: gate.refusal(route) };
}

type DeclarationArgument<P> = [UuidSegment<P>] extends [never]
  ? [declaration?: StaffPageDeclaration<P>]
  : [declaration: StaffPageDeclaration<P>];

export function staffPage<P extends ShopRouteParams, S extends object = SearchParams>(
  Body: StaffPageBody<P, S>,
  ...[declaration]: DeclarationArgument<P>
) {
  const declared: RouteGate<P> & {
    uuids?: readonly UuidSegment<P>[];
    segments?: SegmentChecks<P>["segments"];
  } = declaration ?? {};
  const { uuids = [], segments = {}, ...gate } = declared;
  return async function StaffRoute({
    params,
    searchParams,
  }: {
    params: Promise<P>;
    searchParams?: Promise<S>;
  }) {
    const route = await params;
    for (const segment of uuids) {
      const value = route[segment];
      if (!uuidParam(typeof value === "string" ? value : undefined)) notFound();
    }
    for (const segment of keysOf(segments)) {
      if (!passes(segments, route, segment)) notFound();
    }
    const surface = await requireShopSurface(route.shopSlug, gateFor(gate, route));
    return Body({ surface, params: route, searchParams: (await searchParams) ?? {} });
  };
}
