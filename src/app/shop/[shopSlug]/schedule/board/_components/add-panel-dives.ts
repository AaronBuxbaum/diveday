type DiveSeed = { count: number; siteId: string };

/**
 * The two facts both depths of the panel ask for, and what the full dive plan was seeded with.
 * Once seeded the plan stays mounted, so typed dive briefings outlive a collapse.
 */
export type DiveDraft = { count: number; siteId: string } & (
  | { view: "quick"; seed: DiveSeed | null }
  | { view: "full"; seed: DiveSeed }
);

export type DiveDraftEvent =
  | { type: "counted"; count: number }
  | { type: "sited"; siteId: string }
  | { type: "toggled" };

export function openingDiveDraft({
  startExpanded,
  siteId,
}: {
  startExpanded: boolean;
  siteId: string;
}): DiveDraft {
  const seed = { count: 2, siteId };
  return startExpanded
    ? { ...seed, view: "full", seed }
    : { ...seed, view: "quick", seed: siteId ? seed : null };
}

export function diveDraftReducer(draft: DiveDraft, event: DiveDraftEvent): DiveDraft {
  switch (event.type) {
    case "counted":
      return { ...draft, count: event.count };
    case "sited":
      return { ...draft, siteId: event.siteId };
    case "toggled":
      return draft.view === "full"
        ? { ...draft, view: "quick" }
        : {
            ...draft,
            view: "full",
            seed: draft.seed ?? { count: draft.count, siteId: draft.siteId },
          };
  }
}
