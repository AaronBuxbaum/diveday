/** The panel's action state, outside the `"use server"` file so the client can import it. */
export type BoardLinkState =
  | { status: "idle" }
  | { status: "made"; url: string }
  | { status: "off" }
  | { status: "denied" };

export const IDLE_BOARD_LINK_STATE: BoardLinkState = { status: "idle" };
