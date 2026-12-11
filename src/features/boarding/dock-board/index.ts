/** dock-board public contract: the lobby screen of today's departures, and its link. */

export { canPersonManageShopSettings } from "@/db/accounts/authz";
export {
  type BoardStage,
  boardNamesShown,
} from "./rules";
export {
  type BoardDeparture,
  dockBoardLink,
  makeDockBoardLink,
  openDockBoard,
  readDockBoard,
  turnOffDockBoard,
} from "./store";
