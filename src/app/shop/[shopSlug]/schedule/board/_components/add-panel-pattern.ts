import type { BuilderPattern } from "./builder-types";

/** Where the weekday's usual departure stands: not known, known, or written into the form. */
export type PatternFill =
  | { at: "none" }
  | { at: "found"; pattern: BuilderPattern }
  | { at: "filled"; pattern: BuilderPattern; crew: BuilderPattern["crew"] };

export type PatternFillEvent =
  | { type: "found"; pattern: BuilderPattern }
  | { type: "filled" }
  | { type: "crewRemoved"; id: string }
  | { type: "blanked" };

export function patternFillReducer(fill: PatternFill, event: PatternFillEvent): PatternFill {
  switch (event.type) {
    case "found":
      return fill.at === "filled" ? fill : { at: "found", pattern: event.pattern };
    case "filled":
      return fill.at === "found"
        ? { at: "filled", pattern: fill.pattern, crew: fill.pattern.crew }
        : fill;
    case "crewRemoved":
      return fill.at === "filled"
        ? { ...fill, crew: fill.crew.filter((member) => member.id !== event.id) }
        : fill;
    case "blanked":
      return { at: "none" };
  }
}

/** The usual crew who still go out with the departure. */
export function crewAboard(fill: PatternFill): BuilderPattern["crew"] {
  return fill.at === "filled" ? fill.crew : [];
}
