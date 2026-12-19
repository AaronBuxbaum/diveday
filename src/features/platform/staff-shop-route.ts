import { canPerson } from "@/db/accounts/authz";
import { type AppDb, getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { requireStaffSession } from "@/features/accounts/session";
import type { Permission } from "@/lib/accounts/authz";

export type StaffRouteShop = NonNullable<Awaited<ReturnType<typeof getShopById>>>;

export type StaffRouteSession = Awaited<ReturnType<typeof requireStaffSession>>;

type ShopParams = { readonly shopSlug: string };

export type StaffRouteContext<Params extends ShopParams> = {
  readonly request: Request;
  readonly params: Params;
  readonly db: AppDb;
  readonly shop: StaffRouteShop;
  readonly session: StaffRouteSession;
};

type Capability =
  | { readonly allow?: undefined; readonly refusal?: undefined }
  | { readonly allow: Permission; readonly refusal: string };

export type StaffShopRouteSpec<Params extends ShopParams> = Capability & {
  readonly before?: (request: Request, params: Params) => Response | undefined;
  readonly run: (ctx: StaffRouteContext<Params>) => Promise<Response>;
};

export type StaffShopRoute<Params extends ShopParams> = (
  request: Request,
  context: { params: Promise<Params> },
) => Promise<Response>;

export function staffShopRoute<Params extends ShopParams = ShopParams>(
  spec: StaffShopRouteSpec<Params>,
): StaffShopRoute<Params> {
  return async (request, context) => {
    const params = await context.params;
    const early = spec.before?.(request, params);
    if (early) return early;
    const session = await requireStaffSession();
    const db = await getDb();
    const shop = await getShopById(db, session.user.shopId);
    if (!shop || shop.slug !== params.shopSlug) return new Response("Not found", { status: 404 });
    if (spec.allow && !(await canPerson(db, shop.id, session.user.personId, spec.allow))) {
      return new Response(spec.refusal, { status: 403 });
    }
    return spec.run({ request, params, db, shop, session });
  };
}
