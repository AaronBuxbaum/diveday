/**
 * One moment of a walkthrough: which step's list item to show, which of its drawn screens, and
 * the sentence that names what happens in it.
 */
export type WalkBeat = {
  step: string;
  frame: string;
  /** What she is doing, for a reader whose screen reader follows the walk. */
  caption: string;
  /** How long the screen plays on its own before the tap, in ms; the default is a beat with nothing to do first. */
  lead?: number;
  /** How long the tap lasts, in ms; none (0) where the screen's own pointer has just pressed the last control. */
  tapMs?: number;
  /** How long its finished screen stays, in ms; the default is for a screen with a line to read. */
  hold?: number;
};

export type WalkPhase = "before" | "tap" | "after";

export function walkList(root: HTMLElement | null): HTMLElement | null {
  return root?.querySelector<HTMLElement>("[data-walk-list]") ?? null;
}

export function setWalkPhase(root: HTMLElement | null, phase: WalkPhase): void {
  const list = walkList(root);
  if (list && list.getAttribute("data-walk-phase") !== phase) {
    list.setAttribute("data-walk-phase", phase);
  }
}

/** Marks, in a walk's list or a copy of it, the one item and the one screen this beat shows. */
export function markWalkBeat(list: Element, beat: WalkBeat): void {
  for (const item of list.querySelectorAll("[data-walk-step]")) {
    const current = item.getAttribute("data-walk-step") === beat.step;
    item.toggleAttribute("data-walk-current", current);
    for (const frame of item.querySelectorAll("[data-walk-frame]")) {
      frame.toggleAttribute(
        "data-walk-frame-current",
        current && frame.getAttribute("data-walk-frame") === beat.frame,
      );
    }
  }
}
