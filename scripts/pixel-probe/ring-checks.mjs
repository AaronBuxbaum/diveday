// Whether a focus ring is cut by the box that scrolls or clips around it.
import { DEFAULT_RING_REACH } from "./catalogue.mjs";
import { bottom, left, paddingBox, right, round1, top } from "./geometry.mjs";
import { buildIndex, guide, isVisible, makeFlag } from "./page-index.mjs";

/**
 * The corner test for a rounded clip: is the ring's outermost point at this
 * corner farther from the clip's arc centre than the arc itself?
 */
function cornerClipped(ringBox, ringRadius, clip, clipRadius, corner) {
  if (clipRadius <= 0.5) return false;
  const sx = corner === "tl" || corner === "bl" ? 1 : -1;
  const sy = corner === "tl" || corner === "tr" ? 1 : -1;
  const clipX = sx > 0 ? clip.x : clip.x + clip.w;
  const clipY = sy > 0 ? clip.y : clip.y + clip.h;
  const cx = clipX + sx * clipRadius;
  const cy = clipY + sy * clipRadius;
  const ringX = sx > 0 ? ringBox.x : ringBox.x + ringBox.w;
  const ringY = sy > 0 ? ringBox.y : ringBox.y + ringBox.h;
  // Only a ring whose corner sits inside the clip's corner square can meet the arc.
  if (sx * (ringX - cx) >= 0 || sy * (ringY - cy) >= 0) return false;
  const r = Math.max(0, ringRadius);
  const px = ringX + sx * r * (1 - Math.SQRT1_2);
  const py = ringY + sy * r * (1 - Math.SQRT1_2);
  return Math.hypot(px - cx, py - cy) > clipRadius + 0.75;
}

export const CORNERS = ["tl", "tr", "br", "bl"];

/**
 * Every clipping ancestor that cuts into an element's focus ring, per axis and
 * per corner. `reach` is how far the ring sits outside the box — the global
 * ring's 5px unless a measured focus state says otherwise.
 */
export function ringClips(ix, el, reach) {
  const hits = [];
  if (reach <= 0) return hits;
  const ring = { x: el.x - reach, y: el.y - reach, w: el.w + 2 * reach, h: el.h + 2 * reach };
  let clipper = ix.els[el.cp];
  while (clipper) {
    const clip = paddingBox(clipper);
    // Scrolled or pushed out of its clipper entirely: the box is hidden, not
    // its ring, and that is a different finding.
    const outside =
      (clipper.clipsX && (right(el) < clip.x + 1 || left(el) > right(clip) - 1)) ||
      (clipper.clipsY && (bottom(el) < clip.y + 1 || top(el) > bottom(clip) - 1));
    // A box already running past its clipper by more than a ring's width is
    // scroll content (a chip row) or a clipped box — not a ring problem.
    const spills =
      (clipper.clipsX && (left(el) < clip.x - 2 || right(el) > right(clip) + 2)) ||
      (clipper.clipsY && (top(el) < clip.y - 2 || bottom(el) > bottom(clip) + 2));
    if (!outside && !spills) {
      const sides = {};
      if (clipper.clipsX) {
        if (ring.x < clip.x - 0.5) sides.left = round1(clip.x - ring.x);
        if (right(ring) > right(clip) + 0.5) sides.right = round1(right(ring) - right(clip));
      }
      if (clipper.clipsY) {
        if (ring.y < clip.y - 0.5) sides.top = round1(clip.y - ring.y);
        if (bottom(ring) > bottom(clip) + 0.5) sides.bottom = round1(bottom(ring) - bottom(clip));
      }
      const corners = [];
      if (Object.keys(sides).length === 0 && clipper.clipsX && clipper.clipsY) {
        CORNERS.forEach((corner, k) => {
          const inset = Math.max(
            (clipper.bwl || clipper.bw)[k === 0 || k === 1 ? 0 : 2],
            (clipper.bwl || clipper.bw)[k === 0 || k === 3 ? 3 : 1],
          );
          const clipRadius = Math.max(0, clipper.rad[k] - inset);
          if (cornerClipped(ring, el.rad[k] + reach, clip, clipRadius, corner))
            corners.push(corner);
        });
      }
      if (Object.keys(sides).length > 0 || corners.length > 0) {
        hits.push({ by: clipper.i, sides, corners, clip });
      }
    }
    clipper = ix.els[clipper.cp];
  }
  // The viewport clips sideways too (`body { overflow-x: clip }`).
  const docWidth = ix.snapshot.doc?.width;
  if (docWidth && left(el) >= -2 && right(el) <= docWidth + 2) {
    const sides = {};
    if (ring.x < -0.5) sides.left = round1(-ring.x);
    if (right(ring) > docWidth + 0.5) sides.right = round1(right(ring) - docWidth);
    if (Object.keys(sides).length > 0) {
      hits.push({ by: -1, sides, corners: [], clip: { x: 0, y: 0, w: docWidth, h: 0 } });
    }
  }
  return hits;
}

/**
 * Whether a keyboard can put focus here — what forcing `:focus-visible` on it
 * stands in for. `tabindex="-1"` takes a box out of the tab order: the command
 * palette's options wear it because focus stays in the combobox and the arrows
 * move `aria-activedescendant`, so a ring forced onto one is a state no
 * keyboard reaches (82 dismissed `focus-ring-clipped` flags). A box that is a
 * `-1` in one capture and a tab stop in another (a roving tab stop) is judged
 * where it is the stop. It stays a pointer target either way.
 */
export function takesFocus(el) {
  return Boolean(el.focusable) && !(el.ti < 0);
}

function isFocusCandidate(el) {
  return takesFocus(el) && isVisible(el) && !el.srOnly && el.disabled !== true;
}

/** Focusable elements whose ring *would* be clipped at the global ring's reach. */
export function ringCandidates(snapshot) {
  const ix = buildIndex(snapshot);
  return ix.els
    .filter(isFocusCandidate)
    .filter((el) => ringClips(ix, el, DEFAULT_RING_REACH).length > 0)
    .map((el) => el.i);
}

export function checkFocusRingClipped(ix, rings) {
  const flags = [];
  for (const el of ix.els) {
    if (!isFocusCandidate(el)) continue;
    const measured = rings?.get(el.i);
    const reach = measured === undefined ? DEFAULT_RING_REACH : measured;
    if (reach <= 0) continue;
    const hits = ringClips(ix, el, reach);
    if (hits.length === 0) continue;
    const first = hits[0];
    const by = first.by >= 0 ? ix.els[first.by] : null;
    const where = [
      ...Object.entries(first.sides).map(([side, px]) => `${side} ${px}px`),
      ...first.corners.map((corner) => `${corner} corner`),
    ].join(", ");
    const worstCut = Math.max(0, ...Object.values(first.sides));
    flags.push(
      makeFlag(ix, "focus-ring-clipped", el, {
        // A ring shaved by a pixel or two at the screen's own edge is polish;
        // one cut by a card, or cut away, is visibly off.
        severity: !by && worstCut <= 2 ? "S3" : "S2",
        msg: `focus ring (${reach}px reach${measured === undefined ? ", assumed" : ""}) cut by ${
          by ? `<${by.tag}> ${ix.sigOf(by).slice(0, 60)}` : "the viewport edge"
        } at ${where}`,
        measure: {
          reach,
          measured: measured !== undefined,
          by: by ? ix.sigOf(by) : "viewport",
          sides: first.sides,
          corners: first.corners,
          clippers: hits.length,
        },
        guides: [
          guide(el, "magenta"),
          guide(
            { x: el.x - reach, y: el.y - reach, w: el.w + 2 * reach, h: el.h + 2 * reach },
            "green",
          ),
          ...(by ? [guide(first.clip, "orange")] : []),
        ],
      }),
    );
    // The clipper's own signature is the cluster key's container half, so one
    // `overflow-hidden` card reads as one line whatever sits in it.
    if (by) flags[flags.length - 1].csig = ix.sigOf(by);
  }
  return flags;
}
