import { NextResponse } from "next/server";
import type { DiverSession } from "@/db/accounts/diver-sign-in";
import { type AppDb, getDb } from "@/db/client";
import { currentDiver } from "@/features/accounts/diver-sign-in";
import { shopBySlugCached } from "@/features/platform/shops-cached";
import { publicSignInPath } from "@/lib/public-site/public-routes";

type ShopParams = { readonly shopSlug: string };

export type DiverRouteShop = NonNullable<Awaited<ReturnType<typeof shopBySlugCached>>>;

export type DiverRouteContext<Params extends ShopParams> = {
  readonly request: Request;
  readonly params: Params;
  readonly db: AppDb;
  readonly shop: DiverRouteShop;
  readonly diver: DiverSession;
  readonly land: (path: string) => Response;
};

export type DiverRouteSpec<Params extends ShopParams> = {
  readonly run: (ctx: DiverRouteContext<Params>) => Promise<Response>;
};

export type DiverRoute<Params extends ShopParams> = (
  request: Request,
  context: { params: Promise<Params> },
) => Promise<Response>;

export function diverRoute<Params extends ShopParams = ShopParams>(
  spec: DiverRouteSpec<Params>,
): DiverRoute<Params> {
  return async (request, context) => {
    const params = await context.params;
    const shop = await shopBySlugCached(params.shopSlug);
    if (!shop) return new Response("Not found", { status: 404 });
    const land = (path: string) => NextResponse.redirect(new URL(path, request.url), 303);
    const db = await getDb();
    const diver = await currentDiver(db, shop.id);
    if (!diver) return land(publicSignInPath(shop.slug));
    return spec.run({ request, params, db, shop, diver, land });
  };
}
