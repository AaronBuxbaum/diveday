"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { canPersonManageShopSettings } from "@/db/accounts/authz";
import { getDb } from "@/db/client";
import { requireStaffSession } from "@/features/accounts/session";
import { makeDockBoardLink, turnOffDockBoard } from "@/features/boarding/dock-board";
import { publicAppUrl } from "@/lib/messages/notifications";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import type { BoardLinkState } from "./board-panel-types";

/** The origin a screen in the shop can open: the deployment's public one, else this request's. */
async function boardOrigin(): Promise<string> {
  const configured = publicAppUrl();
  if (configured) return configured;
  const headerList = await headers();
  const host = headerList.get("host") ?? "localhost:3000";
  const loopback = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
  return `${headerList.get("x-forwarded-proto") ?? (loopback ? "http" : "https")}://${host}`;
}

/**
 * Makes a board link (turning off the last one) or turns the board off. The
 * link comes back in the action's result, never a redirect's query string: a
 * standing credential does not belong in history or a referrer. Owners and
 * managers only, checked live.
 */
export async function dockBoardAction(
  _previous: BoardLinkState,
  formData: FormData,
): Promise<BoardLinkState> {
  const session = await requireStaffSession();
  const { shopId, personId, shopSlug } = session.user;
  const db = await getDb();
  if (!(await canPersonManageShopSettings(db, shopId, personId))) return { status: "denied" };
  const path = shopPath(shopSlug, "settings", "dock-board");
  if (formData.get("intent") === "off") {
    await turnOffDockBoard(db, { shopId });
    revalidatePath(path);
    return { status: "off" };
  }
  const token = await makeDockBoardLink(db, { shopId, personId, now: nowDate() });
  revalidatePath(path);
  return { status: "made", url: `${await boardOrigin()}/board/${token}` };
}
