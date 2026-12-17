import type { ActionGate } from "@/features/platform/server-action";

/**
 * **Editing the dive-site library is owner/manager work** (`can(…, "editDiveSites")`). Every staff role
 * reads a site and schedules a trip at it, so the doors a crew member sees never offer an edit;
 * this is the server's answer to a stale tab or a forged post, which lands quietly back on the
 * library with nothing written, and no sentence to explain it.
 */
export const SITE_EDITOR: ActionGate = {
  allow: "editDiveSites",
  refusal: { landing: ["dive-sites"] },
};
