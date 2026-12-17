/** What the public status page may say, as codes. Every component is observed while rendering, never reported from elsewhere: a page that disagrees with the alarms is worse than none. */

export const PLATFORM_COMPONENTS = ["serving", "database"] as const;

type PlatformComponentId = (typeof PLATFORM_COMPONENTS)[number];

/** No `unknown`: everything is checked during this render. */
export type PlatformComponentState = "up" | "down";

export interface PlatformComponent {
  readonly id: PlatformComponentId;
  readonly state: PlatformComponentState;
}

/** `down` is unreachable from the page itself, but the function is total for an external monitor. */
export type PlatformStatus = "ok" | "degraded" | "down";

export function overallPlatformStatus(components: readonly PlatformComponent[]): PlatformStatus {
  if (components.length === 0) return "down";
  const up = components.filter((component) => component.state === "up").length;
  if (up === components.length) return "ok";
  return up === 0 ? "down" : "degraded";
}
