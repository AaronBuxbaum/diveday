"use client";

import type { ReactNode } from "react";
import { useFragmentChoice } from "@/components/use-fragment-choice";
import { BASICS_GROUP_ID, SECTION_IDS, SETTINGS_GROUPS, type SectionId } from "../settings-groups";

const fragments: readonly string[] = SECTION_IDS;
const groupIds: string[] = SETTINGS_GROUPS.map((group) => group.id);
export const SETTINGS_SELECTION_EVENT = "settings-selection-change";
const styles =
  fragments
    .map(
      (fragment) => `
      [data-settings-selection="${fragment}"] [data-settings-group]:not(:has([data-settings-section="${fragment}"])):not(:has([data-settings-urgent])) { display: none; }
      [data-settings-selection="${fragment}"] [data-settings-section]:not([data-settings-section="${fragment}"]),
      [data-settings-selection="${fragment}"] [data-settings-door] { display: none; }
    `,
    )
    .join("\n") +
  groupIds
    .map(
      (group) => `
    [data-settings-selection="group:${group}"] [data-settings-group]:not([data-settings-group="${group}"]):not(:has([data-settings-urgent])) { display: none; }
  `,
    )
    .join("\n");

/** The rail chooses one inline editor; pending data jobs remain visible. */
export function SettingsSelection({
  initialSection,
  children,
}: {
  initialSection: SectionId | null;
  children: ReactNode;
}) {
  const { chosen, hydrated, pending } = useFragmentChoice({
    choose: (fragment) => {
      if (fragments.includes(fragment)) return fragment;
      return groupIds.includes(fragment) ? `group:${fragment}` : null;
    },
    fallback: initialSection ?? `group:${BASICS_GROUP_ID}`,
    held: "[data-settings-group] :active",
    onChosen: (selected) => {
      window.dispatchEvent(new CustomEvent(SETTINGS_SELECTION_EVENT, { detail: selected }));
      const row = document.querySelector<HTMLDetailsElement>(
        `[data-settings-selection] [data-settings-section="${selected}"] details`,
      );
      if (row) row.open = true;
    },
  });

  return (
    <div
      data-hydrated={hydrated ? "true" : undefined}
      data-selection-pending={pending ? "true" : undefined}
      data-settings-selection-root
      data-settings-selection={chosen ?? undefined}
      className="space-y-10"
    >
      <style>{styles}</style>
      {children}
    </div>
  );
}
