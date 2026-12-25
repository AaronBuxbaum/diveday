"use server";

import { makeDockBoardLink, turnOffDockBoard } from "@/features/boarding/dock-board";
import { defineAnswer } from "@/features/platform/server-action";
import { publicAppUrl } from "@/lib/messages/notifications";
import { nowDate } from "@/lib/time/clock";
import { weighSettings } from "../action-gates";
import type { BoardLinkState } from "./board-panel-types";

/** Makes a board link (turning off the last one) or turns the board off. */
export const dockBoardAction = defineAnswer({
  gate: "staff",
  weighs: weighSettings,
  takes: "state",
  run: async (ctx, _input): Promise<BoardLinkState> => {
    const session = ctx.session;
    const { shopId, personId } = session.user;
    const db = ctx.db;
    if (!(await ctx.allowed())) return { status: "denied" };
    const path = ctx.path("settings", "dock-board");
    if (ctx.form.get("intent") === "off") {
      await turnOffDockBoard(db, { shopId });
      ctx.revalidate(path);
      return { status: "off" };
    }
    const token = await makeDockBoardLink(db, { shopId, personId, now: nowDate() });
    ctx.revalidate(path);
    return { status: "made", url: `${publicAppUrl()}/board/${token}` };
  },
});
