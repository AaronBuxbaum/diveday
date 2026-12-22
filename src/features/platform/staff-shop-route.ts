import { redirect } from "next/navigation";
import { canPerson } from "@/db/accounts/authz";
import { type AppDb, getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession, type ShopSurfaceOptions } from "@/features/accounts/session";
import type { Permission } from "@/lib/accounts/authz";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";

export type StaffRouteShop = NonNullable<Awaited<ReturnType<typeof getShopById>>>;

export type StaffRouteSession = Awaited<ReturnType<typeof requireStaffSession>>;

type ShopParams = { readonly shopSlug: string };

type NoShopParams = { readonly shopSlug?: undefined };

export type StaffRouteContext<Params extends ShopParams | NoShopParams> = {
  readonly request: Request;
  readonly params: Params;
  readonly db: AppDb;
  readonly shop: StaffRouteShop;
  readonly session: StaffRouteSession;
};

type NoticeRefusal = NonNullable<ShopSurfaceOptions["refusal"]>;

type Capability =
  | { readonly allow?: undefined; readonly refusal?: undefined }
  | { readonly allow: Permission; readonly refusal: string | NoticeRefusal };

type ShopFrom<Params> = Params extends ShopParams
  ? { readonly shopFrom?: undefined }
  : { readonly shopFrom: "session" };

export type StaffShopRouteSpec<Params extends ShopParams | NoShopParams> = Capability &
  ShopFrom<Params> & {
    readonly before?: (request: Request, params: Params) => Response | undefined;
    readonly run: (ctx: StaffRouteContext<Params>) => Promise<Response>;
  };

export type StaffShopRoute<Params extends ShopParams | NoShopParams> = (
  request: Request,
  context: { params: Promise<Params> },
) => Promise<Response>;

function refuse(shop: StaffRouteShop, refusal: string | NoticeRefusal): Response {
  if (typeof refusal === "string") return new Response(refusal, { status: 403 });
  redirect(noticeUrl(shopPath(shop.slug, ...(refusal.landing ?? [])), refusal.notice));
}

export function staffShopRoute<Params extends ShopParams | NoShopParams = ShopParams>(
  spec: StaffShopRouteSpec<Params>,
): StaffShopRoute<Params> {
  return async (request, context) => {
    const params = await context.params;
    const early = spec.before?.(request, params);
    if (early) return early;
    const session = await requireStaffSession();
    const db = await getDb();
    const shop = await getShopById(db, session.user.shopId);
    const namesAnotherShop = spec.shopFrom !== "session" && shop?.slug !== params.shopSlug;
    if (!shop || namesAnotherShop) return new Response("Not found", { status: 404 });
    if (spec.allow && !(await canPerson(db, shop.id, session.user.personId, spec.allow))) {
      return refuse(shop, spec.refusal);
    }
    return spec.run({ request, params, db, shop, session });
  };
}
