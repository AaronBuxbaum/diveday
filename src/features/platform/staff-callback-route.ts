import { NextResponse } from "next/server";
import { canPerson } from "@/db/accounts/authz";
import { type AppDb, getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import type { StaffRouteSession } from "@/features/platform/staff-shop-route";
import type { Permission } from "@/lib/accounts/authz";
import { type NoticeArg, noticeUrl, shopPath } from "@/lib/platform/staff-notices";

export type StaffCallbackLand = <Code extends string>(notice: NoticeArg<Code>) => NextResponse;

export type StaffCallbackContext = {
  readonly request: Request;
  readonly db: AppDb;
  readonly session: StaffRouteSession;
  readonly land: StaffCallbackLand;
};

export type StaffCallbackRouteSpec<Refusal extends string> = {
  readonly allow: Permission;
  readonly refusal: NoticeArg<Refusal>;
  readonly landing: readonly string[];
  readonly run: (ctx: StaffCallbackContext) => Promise<Response>;
};

export type StaffCallbackRoute = (request: Request) => Promise<Response>;

export function staffCallbackRoute<Refusal extends string>(
  spec: StaffCallbackRouteSpec<Refusal>,
): StaffCallbackRoute {
  return async (request) => {
    const session = await requireStaffSession();
    const db = await getDb();
    const land: StaffCallbackLand = (notice) =>
      NextResponse.redirect(
        new URL(noticeUrl(shopPath(session.user.shopSlug, ...spec.landing), notice), request.url),
      );
    if (!(await canPerson(db, session.user.shopId, session.user.personId, spec.allow))) {
      return land(spec.refusal);
    }
    return spec.run({ request, db, session, land });
  };
}
