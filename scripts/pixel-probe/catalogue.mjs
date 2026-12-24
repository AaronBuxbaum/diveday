// What the pixel probe checks, and the measures it checks against.

/** The global focus ring (globals.css): a 3px outline at a 2px offset. */
export const GLOBAL_RING = { width: 3, offset: 2 };
/**
 * Its inset twin, `focus-ring-inset` (globals.css): the same 3px drawn wholly
 * inside the box, for a row flush in a clipping container. One ring in two
 * placements, so neither is "drawn two ways".
 */
export const GLOBAL_RING_INSET = { width: 3, offset: -3 };
/** How far that ring reaches outside the box it surrounds. */
export const DEFAULT_RING_REACH = GLOBAL_RING.width + GLOBAL_RING.offset;
/** docs/design/principles.md §2: touch targets ≥ 44 px. */
export const MIN_TARGET = 44;
/** A painted box this close to a rounded ancestor's corner should nest inside it. */
export const CORNER_NEAR = 8;

/**
 * Every check the probe runs: its number in the brief, the rubric class it
 * measures (docs/design/pixel-craft.md), and its default severity.
 */
export const CHECKS = {
  "focus-ring-clipped": { n: 1, cls: 9, severity: "S2", title: "Focus ring clipped" },
  "focus-invisible": { n: 11, cls: 7, severity: "S2", title: "Focus changes nothing visible" },
  "focus-ring-differs": {
    n: 11,
    cls: 12,
    severity: "S2",
    title: "Focus ring is not the global ring",
  },
  "nested-corners": { n: 2, cls: 6, severity: "S2", title: "Corners do not nest" },
  "off-centre": { n: 3, cls: 1, severity: "S2", title: "Content off centre" },
  "three-part-row": {
    n: 4,
    cls: 1,
    severity: "S2",
    title: "Middle of a three-part row off centre",
  },
  "mismatched-controls": { n: 5, cls: 12, severity: "S2", title: "Controls in one row differ" },
  "text-beside-control": {
    n: 6,
    cls: 1,
    severity: "S2",
    title: "Text misaligned beside a control",
  },
  "ragged-edges": { n: 7, cls: 3, severity: "S2", title: "Left edges almost aligned" },
  "ragged-column": { n: 7, cls: 3, severity: "S2", title: "Repeated child wanders across rows" },
  "uneven-gaps": { n: 8, cls: 4, severity: "S2", title: "Uneven gaps between like siblings" },
  "phantom-gap": { n: 8, cls: 4, severity: "S2", title: "Empty child doubles a gap" },
  "page-overflow": { n: 9, cls: 9, severity: "S1", title: "Page overflows sideways" },
  "text-spill": { n: 9, cls: 9, severity: "S2", title: "Text spills out of its box" },
  "hard-clip": { n: 9, cls: 9, severity: "S1", title: "Text hard-clipped" },
  truncated: { n: 9, cls: 8, severity: "S3", title: "Text truncated" },
  "small-target": { n: 10, cls: 7, severity: "S2", title: "Target under 44px" },
  "hover-shift": { n: 11, cls: 7, severity: "S2", title: "Layout shifts on hover" },
  "focus-shift": { n: 11, cls: 7, severity: "S2", title: "Layout shifts on focus" },
  "fill-corners": {
    n: 11,
    cls: 6,
    severity: "S2",
    title: "Hover fill ignores its container's corner",
  },
  "fill-tight": { n: 11, cls: 5, severity: "S2", title: "Content within 4px of its hover fill" },
  "census-near-miss": { n: 12, cls: 12, severity: "S2", title: "One component, two sizes" },
};

/** The cheap checks the width sweep runs at 360/640/768/1024. */
export const SWEEP_CHECKS = new Set([
  "page-overflow",
  "text-spill",
  "hard-clip",
  "off-centre",
  "mismatched-controls",
  "text-beside-control",
  "three-part-row",
]);
