import { CORNER_NEAR } from "./catalogue.mjs";
import { bottom, contentBox, overlapY, paddingBox, right, round1 } from "./geometry.mjs";
import {
  contentBounds,
  flowKids,
  guide,
  isPainted,
  isVisible,
  makeFlag,
  maxRadius,
  visibleEdges,
} from "./page-index.mjs";
import { CORNERS } from "./ring-checks.mjs";

/** @typedef {{ corner: string, expected: number, actual: number, gap: number, outerRadius: number, miss: number }} CornerMiss */

function paintsCorner(el, k) {
  if ((el.bg && el.op > 0.01) || el.shadow) return true;
  const [bt, br, bb, bl] = el.bw || [0, 0, 0, 0];
  const vertical = k === 0 || k === 1 ? bt : bb;
  const horizontal = k === 0 || k === 3 ? bl : br;
  return vertical > 0 && horizontal > 0;
}

function nestedCornerMiss(el, outer, outerClips) {
  /** @type {CornerMiss | null} */
  let worst = null;
  const borders = outer.bwl || outer.bw || [0, 0, 0, 0];
  for (const [k, corner] of CORNERS.entries()) {
    const outerRadius = outer.rad[k];
    if (outerRadius <= 0.5) continue;
    const dx = corner === "tl" || corner === "bl" ? el.x - outer.x : right(outer) - right(el);
    const dy = corner === "tl" || corner === "tr" ? el.y - outer.y : bottom(outer) - bottom(el);
    if (dx < -0.5 || dy < -0.5) continue;
    if (dx > CORNER_NEAR || dy > CORNER_NEAR) continue;
    const gap = (dx + dy) / 2;
    // A box paints a corner with a fill, a shadow, or both borders that meet
    // there; a lone `border-t` rule has no bottom corners to nest.
    if (!paintsCorner(el, k)) continue;
    // Flush against the padding box of a clipping, rounded ancestor: the clip
    // rounds the corner to the border's inner curve, which nests by
    // construction. Measured from inside the border — a 1px-bordered card's
    // flush child sits 1px from the outer edge and 0px from the clip.
    const border = Math.max(
      borders[k === 0 || k === 1 ? 0 : 2],
      borders[k === 0 || k === 3 ? 3 : 1],
    );
    if (outerClips && gap - border < 0.75) continue;
    const expected = Math.max(0, outerRadius - gap);
    const actual = el.rad[k];
    const miss = Math.abs(actual - expected);
    if (miss > 2 && (!worst || miss > worst.miss)) {
      worst = { corner, expected: round1(expected), actual, gap: round1(gap), outerRadius, miss };
    }
  }
  return worst;
}

export function checkNestedCorners(ix) {
  const flags = [];
  for (const el of ix.els) {
    if (!isVisible(el) || !isPainted(el)) continue;
    let outer = ix.els[el.p];
    let outerClips = false;
    while (outer) {
      if (outer.clips) outerClips = true;
      if ((isPainted(outer) || outer.clips) && maxRadius(outer) > 0.5) break;
      outer = ix.els[outer.p];
    }
    if (!outer) continue;
    // A box that paints exactly what its parent already paints is not seen.
    const seen =
      (el.bw || []).some((width) => width > 0) || el.shadow || el.bgc !== outer.bgc || !outer.bg;
    if (!seen) continue;
    const miss = nestedCornerMiss(el, outer, outerClips || outer.clips);
    if (!miss) continue;
    flags.push(
      makeFlag(ix, "nested-corners", el, {
        severity: miss.miss >= 4 ? "S2" : "S3",
        msg: `${miss.corner} radius ${miss.actual}px, ${miss.gap}px inside a ${miss.outerRadius}px corner — nests at ≈${miss.expected}px`,
        measure: miss,
        guides: [guide(el, "magenta"), guide(outer, "orange")],
      }),
    );
  }
  return flags;
}

/** Which axes this element's own styles ask to centre its content on. */
export function centringAxes(el) {
  const axes = { x: false, y: false };
  const flex = /flex/.test(el.disp);
  const grid = /grid/.test(el.disp);
  if (flex) {
    const row = !/column/.test(el.fd);
    const main = el.jc === "center";
    const cross = el.ai === "center";
    if (row) {
      axes.x = main;
      axes.y = cross;
    } else {
      axes.x = cross;
      axes.y = main;
    }
  } else if (grid) {
    axes.x = el.ji === "center" || el.jc === "center";
    axes.y = el.ai === "center" || el.ac === "center";
  } else {
    if (el.ta === "center" && (el.text || []).length > 0) axes.x = true;
    if (el.tag === "button") {
      axes.x = el.ta === "center";
      axes.y = true;
    }
  }
  return axes;
}

export function checkOffCentre(ix) {
  const flags = [];
  for (const el of ix.els) {
    if (!isVisible(el) || el.pseudo) continue;
    const axes = centringAxes(el);
    if (!axes.x && !axes.y) continue;
    const kids = flowKids(ix, el);
    if (kids.length === 0 && (el.text || []).length === 0) continue;
    // A child that is itself stretched to fill the box leaves nothing to centre.
    const content = contentBounds(ix, el);
    if (!content) continue;
    // Judged against the edges a person can see on that axis; an axis with
    // no visible edges only against the element's own content box, where
    // anything but a pseudo-element or an empty child is centred by layout.
    const edges = visibleEdges(ix, el);
    const inner = contentBox(el);
    const pad = paddingBox(el);
    const box = {
      x: edges.x ? pad.x : inner.x,
      w: edges.x ? pad.w : inner.w,
      y: edges.y ? pad.y : inner.y,
      h: edges.y ? pad.h : inner.h,
    };
    const found = {};
    // Text that wraps to several start-aligned lines fills its flex item and
    // hugs the start edge by `text-align`, not by a centring mistake.
    const wrapsStart =
      ((el.text || []).length > 1 && el.ta !== "center") ||
      kids.some((kid) => (kid.text || []).length > 1 && kid.ta !== "center");
    if (axes.x && !wrapsStart && content.w <= inner.w + 0.5 && el.ta !== "left") {
      const offset = (content.x - box.x - (right(box) - right(content))) / 2;
      if (Math.abs(offset) > 1) found.x = round1(offset);
    }
    if (axes.y && content.h <= inner.h + 0.5) {
      const offset = (content.y - box.y - (bottom(box) - bottom(content))) / 2;
      if (Math.abs(offset) > 1) found.y = round1(offset);
    }
    if (found.x === undefined && found.y === undefined) continue;
    const worst = Math.max(Math.abs(found.x || 0), Math.abs(found.y || 0));
    const asymmetricPadding = el.pad[1] !== el.pad[3] || el.pad[0] !== el.pad[2];
    flags.push(
      makeFlag(ix, "off-centre", el, {
        severity: worst >= 2 ? "S2" : "S3",
        msg: `content ${[
          found.x !== undefined ? `${found.x > 0 ? "right" : "left"} ${Math.abs(found.x)}px` : "",
          found.y !== undefined ? `${found.y > 0 ? "low" : "high"} ${Math.abs(found.y)}px` : "",
        ]
          .filter(Boolean)
          .join(", ")} of centre${asymmetricPadding ? ` (padding ${el.pad.join("/")})` : ""}`,
        measure: { ...found, padding: el.pad, box: [box.x, box.y, box.w, box.h] },
        guides: [guide(box, "magenta"), guide(content, "cyan")],
      }),
    );
  }
  return flags;
}

export function checkThreePartRows(ix) {
  const flags = [];
  for (const el of ix.els) {
    if (!isVisible(el) || !/flex/.test(el.disp) || /column/.test(el.fd)) continue;
    if (el.jc !== "space-between") continue;
    const kids = flowKids(ix, el, { keepTiny: true });
    if (kids.length !== 3) continue;
    const [first, middle, last] = kids;
    if (!isVisible(middle)) continue;
    // One line: all three share it.
    if (overlapY(first, middle) < -0.5 && first.h > 1) continue;
    if (overlapY(last, middle) < -0.5 && last.h > 1) continue;
    const box = contentBox(el);
    const midContent = contentBounds(ix, middle) || middle;
    const offset = (midContent.x + midContent.w / 2 - (box.x + box.w / 2)) / 1;
    if (Math.abs(offset) <= 2) continue;
    const hollow = [first, last].filter((kid) => kid.w <= 1 || !isVisible(kid)).length;
    flags.push(
      makeFlag(ix, "three-part-row", middle, {
        msg: `middle of a spread row sits ${round1(Math.abs(offset))}px ${
          offset > 0 ? "right" : "left"
        } of centre${hollow ? " — one side is an empty placeholder" : ""}`,
        measure: {
          offset: round1(offset),
          sides: [round1(first.w), round1(last.w)],
          placeholder: hollow > 0,
        },
        guides: [guide(box, "orange"), guide(midContent, "magenta")],
      }),
    );
    flags[flags.length - 1].csig = ix.sigOf(el);
  }
  return flags;
}
