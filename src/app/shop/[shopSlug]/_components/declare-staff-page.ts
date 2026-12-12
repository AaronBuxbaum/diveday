import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import {
  requireShopSurface,
  type ShopSurface,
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

export type StaffPageDeclaration<P> = ShopSurfaceOptions & RowSegments<P>;

type DeclarationArgument<P> = [UuidSegment<P>] extends [never]
  ? [declaration?: StaffPageDeclaration<P>]
  : [declaration: StaffPageDeclaration<P>];

export function staffPage<P extends ShopRouteParams, S extends object = SearchParams>(
  Body: StaffPageBody<P, S>,
  ...[declaration]: DeclarationArgument<P>
) {
  const { uuids = [], ...gate } = (declaration ?? {}) as StaffPageDeclaration<P> & {
    uuids?: readonly UuidSegment<P>[];
  };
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
    const surface = await requireShopSurface(route.shopSlug, gate as ShopSurfaceOptions);
    return Body({ surface, params: route, searchParams: (await searchParams) ?? ({} as S) });
  };
}
