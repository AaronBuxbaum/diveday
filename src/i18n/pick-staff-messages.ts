import { type MessagePathsIn, type MessageSection, pickMessages } from "./pick-messages";
import type { StaffMessages } from "./staff-messages";

/** A place in the staff bundle: a file (`calendar`), a section (`schedule.builder`), or one message. */
export type StaffMessagePath = MessagePathsIn<StaffMessages>;

/** Only the named parts of the staff bundle, each at its own path. */
export function pickStaffMessages(
  bundle: StaffMessages,
  paths: readonly StaffMessagePath[],
): MessageSection {
  return pickMessages(bundle, "staff bundle", paths);
}
