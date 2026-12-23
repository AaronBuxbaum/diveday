import { auth, type DiveDaySession } from "@/db/accounts/auth";
import { canPerson, loadActiveStaffRoles } from "@/db/accounts/authz";
import { type AppDb, getDb } from "@/db/client";
import { getShopById } from "@/db/shop-setup/shops";
import { isCrossSiteHeaders } from "@/features/platform/same-origin";
import type { StaffRouteShop } from "@/features/platform/staff-shop-route";
import { isStaff, type Permission } from "@/lib/accounts/authz";
import { withE2EApiTiming } from "@/lib/platform/observability/query-timing";

export const STAFF_API_NO_STORE = { "Cache-Control": "private, no-store" } as const;

export type StaffApiRefusal = "cross_site" | "signed_out" | "no_shop" | "not_allowed";

export type StaffApiContext<Params extends object> = {
  readonly request: Request;
  readonly params: Params;
  readonly db: AppDb;
  readonly shop: StaffRouteShop;
  readonly session: DiveDaySession;
  readonly user: DiveDaySession["user"];
};

export type StaffApiRouteSpec<Params extends object> = {
  readonly allow?: Permission;
  readonly before?: (request: Request) => Response | undefined;
  readonly refused?: (reason: StaffApiRefusal, request: Request) => Response | undefined;
  readonly timedAs?: string;
  readonly run: (ctx: StaffApiContext<Params>) => Promise<Response>;
};

type RouteContext<Params extends object> = keyof Params extends never
  ? []
  : [context: { params: Promise<Params> }];

export type StaffApiRoute<Params extends object> = (
  request: Request,
  ...context: RouteContext<Params>
) => Promise<Response>;

const REFUSALS = {
  cross_site: { error: "forbidden", status: 403 },
  signed_out: { error: "authentication_required", status: 401 },
  no_shop: { error: "not_found", status: 404 },
  not_allowed: { error: "forbidden", status: 403 },
} as const satisfies Record<StaffApiRefusal, { error: string; status: number }>;

function refusal(reason: StaffApiRefusal): Response {
  const { error, status } = REFUSALS[reason];
  return Response.json({ error }, { status, headers: STAFF_API_NO_STORE });
}

type Opened = Omit<StaffApiContext<object>, "request" | "params">;

async function openStaffApi(
  request: Request,
  allow: Permission | undefined,
): Promise<Opened | StaffApiRefusal> {
  if (request.method !== "GET" && isCrossSiteHeaders(request.headers)) return "cross_site";
  const session = await auth();
  if (!session?.user || !isStaff(session.user.roles)) return "signed_out";
  const { user } = session;
  const db = await getDb();
  const shop = await getShopById(db, user.shopId);
  if (!shop) return "no_shop";
  if (allow) {
    if (!(await canPerson(db, shop.id, user.personId, allow))) return "not_allowed";
  } else if (!isStaff((await loadActiveStaffRoles(db, shop.id, user.personId)) ?? undefined)) {
    return "signed_out";
  }
  return { db, shop, session, user };
}

export function staffApiRoute<Params extends object = object>(
  spec: StaffApiRouteSpec<Params>,
): StaffApiRoute<Params>;
export function staffApiRoute(
  spec: StaffApiRouteSpec<object>,
): (request: Request, context?: { params: Promise<object> }) => Promise<Response> {
  const answer = async (request: Request, params: Promise<object>): Promise<Response> => {
    const early = spec.before?.(request);
    if (early) return early;
    const opened = await openStaffApi(request, spec.allow);
    if (typeof opened === "string") return spec.refused?.(opened, request) ?? refusal(opened);
    return spec.run({ request, params: await params, ...opened });
  };
  return (request, context) => {
    const params = context?.params ?? Promise.resolve({});
    return spec.timedAs
      ? withE2EApiTiming(spec.timedAs, () => answer(request, params))
      : answer(request, params);
  };
}
