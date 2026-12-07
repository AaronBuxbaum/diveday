"use server";

import { headers } from "next/headers";
import { canPersonManageShopSettings } from "@/db/accounts/authz";
import { makeDockBoardLink, turnOffDockBoard } from "@/features/boarding/dock-board";
import { defineAnswer } from "@/features/platform/server-action";
import { publicAppUrl } from "@/lib/messages/notifications";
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
export const dockBoardAction = defineAnswer({
  gate: "staff",
  takes: "state",
  run: async (ctx, _input): Promise<BoardLinkState> => {
    const session = ctx.session;
    const { shopId, personId } = session.user;
    const db = ctx.db;
    if (!(await canPersonManageShopSettings(db, shopId, personId))) return { status: "denied" };
    const path = ctx.path("settings", "dock-board");
    if (ctx.form.get("intent") === "off") {
      await turnOffDockBoard(db, { shopId });
      ctx.revalidate(path);
      return { status: "off" };
    }
    const token = await makeDockBoardLink(db, { shopId, personId, now: nowDate() });
    ctx.revalidate(path);
    return { status: "made", url: `${await boardOrigin()}/board/${token}` };
  },
});
