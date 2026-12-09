/** dock-board public contract: the lobby screen of today's departures, and its link. */

export { canPersonManageShopSettings } from "@/db/accounts/authz";
export {
  type BoardMark,
  type BoardPerson,
  type BoardStage,
  type BoardStageInput,
  boardDepartureStage,
  boardName,
  boardNamesShown,
  boardRoster,
} from "./rules";
export {
  type BoardDeparture,
  type DockBoard,
  dockBoardLink,
  makeDockBoardLink,
  openDockBoard,
  readDockBoard,
  turnOffDockBoard,
} from "./store";
