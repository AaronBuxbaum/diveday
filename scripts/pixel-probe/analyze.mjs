/**
 * **The pixel probe's judgement: pure functions over collected geometry.**
 *
 * `collect.mjs` walks a rendered page and hands back boxes; this module turns
 * those boxes into *candidates* — never verdicts. A flag here says "these
 * numbers look like a defect of this class"; a person (or an auditor agent)
 * decides, with the crop in front of them, whether it is one. That split is
 * the whole design: a probe that keeps flagging correct code gets ignored, so
 * every check below is written to leave the common correct shapes alone, and
 * the tests hold as many "leaves alone" cases as flagging ones.
 *
 * Nothing here touches a browser, a file or a clock, which is what lets the
 * tests drive it with synthetic geometry. Each family of checks has its own
 * `*-checks.mjs`; `analyzeSnapshot` runs the ones a caller asks for. The numbers it enforces come from
 * `src/app/globals.css` (the 3px focus ring at a 2px offset; the 12/12/20
 * radius ladder) and `docs/design/forms-and-controls.md` (44px targets, one
 * control height per row); `docs/design/pixel-craft.md` is the rubric that
 * names each class, its tolerance and its severity.
 */

import { checkRaggedColumns, checkRaggedEdges } from "./edge-checks.mjs";
import { buildIndex } from "./page-index.mjs";
import { checkFocusRingClipped } from "./ring-checks.mjs";
import { checkRows } from "./row-checks.mjs";
import { checkNestedCorners, checkOffCentre, checkThreePartRows } from "./shape-checks.mjs";
import { checkGaps, checkOverflow } from "./spacing-checks.mjs";
import { checkTargets } from "./target-checks.mjs";

const ALL_STATIC = [
  "focus-ring-clipped",
  "nested-corners",
  "off-centre",
  "three-part-row",
  "mismatched-controls",
  "text-beside-control",
  "ragged-edges",
  "ragged-column",
  "uneven-gaps",
  "phantom-gap",
  "page-overflow",
  "text-spill",
  "hard-clip",
  "truncated",
  "small-target",
];

/**
 * Every static check over one snapshot.
 *
 * @param {object} snapshot what `collectGeometry` returned
 * @param {{ checks?: Iterable<string>, rings?: Map<number, number>, targets?: boolean }} [options]
 *   `rings` carries measured focus-ring reaches by element index (the state
 *   pass measures them; anything absent is assumed to wear the global ring).
 *   `targets` turns the 44px check on — it belongs to the phone and tablet
 *   widths, where a finger is the pointer.
 */
export function analyzeSnapshot(snapshot, options = {}) {
  const ix = buildIndex(snapshot);
  const enabled = new Set(options.checks ? [...options.checks] : ALL_STATIC);
  if (!options.targets) enabled.delete("small-target");
  const flags = [];
  if (enabled.has("focus-ring-clipped")) flags.push(...checkFocusRingClipped(ix, options.rings));
  if (enabled.has("nested-corners")) flags.push(...checkNestedCorners(ix));
  if (enabled.has("off-centre")) flags.push(...checkOffCentre(ix));
  if (enabled.has("three-part-row")) flags.push(...checkThreePartRows(ix));
  if (enabled.has("mismatched-controls") || enabled.has("text-beside-control")) {
    flags.push(...checkRows(ix, enabled));
  }
  if (enabled.has("ragged-edges")) flags.push(...checkRaggedEdges(ix));
  if (enabled.has("ragged-column")) flags.push(...checkRaggedColumns(ix));
  if (enabled.has("uneven-gaps") || enabled.has("phantom-gap"))
    flags.push(...checkGaps(ix, enabled));
  flags.push(...checkOverflow(ix, enabled));
  if (enabled.has("small-target")) flags.push(...checkTargets(ix));
  return flags;
}
