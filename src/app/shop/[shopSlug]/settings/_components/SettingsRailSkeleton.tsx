import { RAIL_ROW_BOX } from "@/components/ui/rail";
import { BASICS_GROUP_ID, SETTINGS_GROUPS, SETTINGS_RAIL_ROWS } from "../settings-groups";
import {
  SETTINGS_RAIL_COLUMN_CLASS,
  SETTINGS_RAIL_CONTENT_CLASS,
  SETTINGS_RAIL_FRAME_CLASS,
  SETTINGS_RAIL_LABEL_CLASS,
  SETTINGS_RAIL_LABEL_WORDS_CLASS,
} from "./settings-rail-geometry";

/**
 * **The rail, drawn as bars**, while `SettingsRailPanel`'s session, shop and permission reads
 * stream in (`settings/layout.tsx`).
 */
export function SettingsRailSkeleton() {
  return (
    <div className={SETTINGS_RAIL_COLUMN_CLASS} aria-hidden="true">
      <div
        className={`${SETTINGS_RAIL_FRAME_CLASS} animate-pulse overflow-y-hidden lg:overflow-x-hidden lg:overflow-y-auto`}
      >
        <div className={SETTINGS_RAIL_CONTENT_CLASS}>
          {SETTINGS_GROUPS.filter((group) => group.id === BASICS_GROUP_ID).map((group) => (
            <div key={group.id} className="contents lg:block">
              <div className={`hidden ${SETTINGS_RAIL_LABEL_CLASS} lg:block`}>
                <div className={SETTINGS_RAIL_LABEL_WORDS_CLASS}>
                  <div className="h-4 w-24 rounded bg-surface-sunken" />
                </div>
              </div>
              {SETTINGS_RAIL_ROWS.filter((row) => row.group === group.id).map((row) => (
                <div key={row.id} className={`${RAIL_ROW_BOX} w-max shrink-0 lg:w-full lg:shrink`}>
                  <div className="h-5 w-36 rounded bg-surface-sunken" />
                </div>
              ))}
            </div>
          ))}
          <div className={`${RAIL_ROW_BOX} w-max shrink-0 lg:w-full`}>
            <div className="h-5 w-36 rounded bg-surface-sunken" />
          </div>
        </div>
      </div>
    </div>
  );
}
