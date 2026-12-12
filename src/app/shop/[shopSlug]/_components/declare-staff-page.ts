import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  requireShopSurface,
  type ShopSurface,
  type ShopSurfaceGate,
  type ShopSurfaceOptions,
} from "@/features/accounts/session";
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
  searchParams: S;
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
  if (typeof gate.refusal !== "function") return gate as ShopSurfaceOptions;
  return { allow: gate.allow as ShopSurfaceGate, refusal: gate.refusal(route) };
}

type DeclarationArgument<P> = [UuidSegment<P>] extends [never]
  ? [declaration?: StaffPageDeclaration<P>]
  : [declaration: StaffPageDeclaration<P>];

export function staffPage<P extends ShopRouteParams, S extends object = SearchParams>(
  Body: StaffPageBody<P, S>,
  ...[declaration]: DeclarationArgument<P>
) {
  const {
    uuids = [],
    segments = {},
    ...gate
  } = (declaration ?? {}) as StaffPageDeclaration<P> & {
    uuids?: readonly UuidSegment<P>[];
  };
  const segmentChecks = Object.entries(segments) as [keyof P, (value: unknown) => boolean][];
  return async function StaffRoute({
    params,
    searchParams,
  }: {
    params: Promise<P>;
    searchParams?: Promise<S>;
  }) {
    const route = await params;
    for (const segment of uuids) {
      if (!uuidParam(route[segment] as string)) notFound();
    }
    for (const [segment, valid] of segmentChecks) {
      if (!valid(route[segment])) notFound();
    }
    const surface = await requireShopSurface(route.shopSlug, gateFor(gate as RouteGate<P>, route));
    return Body({ surface, params: route, searchParams: (await searchParams) ?? ({} as S) });
  };
}
