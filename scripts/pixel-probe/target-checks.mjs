// Whether a control is big enough to press.
import { MIN_TARGET } from "./catalogue.mjs";
import { bottom, paddingBox, right, round1, } from "./geometry.mjs";
import { guide, isAncestor, isVisible, makeFlag } from "./page-index.mjs";

function labelledByTallLabel(ix, el) {
  if (el.tag !== "input") return false;
  let cursor = ix.els[el.p];
  for (let depth = 0; cursor && depth < 4; depth += 1) {
    if (cursor.tag === "label") return cursor.h >= MIN_TARGET;
    cursor = ix.els[cursor.p];
  }
  return false;
}

/**
 * The box a finger actually meets: the element's own, or — for a link whose
 * `::after` is stretched over its nearest positioned ancestor — that
 * ancestor's, cut down by any clipping ancestor in between. The cut is the
 * lesson of issue #786: `DiverList`'s overlay was believed to cover its row
 * while `Td`'s `overflow-hidden` clipped it to the cell.
 *
 * **A control that positions itself owns its `::after`** (`overlayInset`,
 * its four offsets): the box grows by them — `InfoHint`'s 20px disc with
 * `after:-inset-3`, the counter's 28px blocked name with `after:-inset-y-2`,
 * each 44px to a finger — cut by every clipping ancestor, and never smaller
 * than the control's own box, so a decoration drawn inside it (a knob, an
 * underline bar) takes nothing away.
 */
export function hitBox(ix, el) {
  if (el.overlayInset) return ownOverlayBox(ix, el);
  if (el.overlay !== "after") return { x: el.x, y: el.y, w: el.w, h: el.h };
  let host = ix.els[el.p];
  while (host && host.pos === "static") host = ix.els[host.p];
  if (!host) return { x: el.x, y: el.y, w: el.w, h: el.h };
  let box = paddingBox(host);
  let clipper = ix.els[el.cp];
  while (clipper && clipper.i !== host.i && isAncestor(ix, host, clipper)) {
    const clip = paddingBox(clipper);
    const x1 = clipper.clipsX ? Math.max(box.x, clip.x) : box.x;
    const x2 = clipper.clipsX ? Math.min(right(box), right(clip)) : right(box);
    const y1 = clipper.clipsY ? Math.max(box.y, clip.y) : box.y;
    const y2 = clipper.clipsY ? Math.min(bottom(box), bottom(clip)) : bottom(box);
    box = { x: x1, y: y1, w: Math.max(0, x2 - x1), h: Math.max(0, y2 - y1) };
    clipper = ix.els[clipper.cp];
  }
  return box;
}

function ownOverlayBox(ix, el) {
  const [top, right, bottom, left] = el.overlayInset;
  const own = paddingBox(el);
  let x1 = own.x + left;
  let y1 = own.y + top;
  let x2 = own.x + own.w - right;
  let y2 = own.y + own.h - bottom;
  for (let clipper = ix.els[el.cp]; clipper; clipper = ix.els[clipper.cp]) {
    const clip = paddingBox(clipper);
    if (clipper.clipsX) {
      x1 = Math.max(x1, clip.x);
      x2 = Math.min(x2, clip.x + clip.w);
    }
    if (clipper.clipsY) {
      y1 = Math.max(y1, clip.y);
      y2 = Math.min(y2, clip.y + clip.h);
    }
  }
  x1 = Math.min(x1, el.x);
  y1 = Math.min(y1, el.y);
  x2 = Math.max(x2, el.x + el.w);
  y2 = Math.max(y2, el.y + el.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

export function checkTargets(ix) {
  const flags = [];
  for (const el of ix.els) {
    if (!el.focusable || !isVisible(el) || el.srOnly || el.inImg) continue;
    if (el.tag === "a" && /^skip to/i.test(el.label)) continue;
    if (labelledByTallLabel(ix, el)) continue;
    if (el.inProse) continue;
    const hit = hitBox(ix, el);
    if (hit.h >= MIN_TARGET && hit.w >= MIN_TARGET) continue;
    const short = hit.h < MIN_TARGET;
    flags.push(
      makeFlag(ix, "small-target", el, {
        msg: `${el.tag} "${el.label}" is ${round1(hit.w)}×${round1(hit.h)}px (${
          short ? "height" : "width"
        } under ${MIN_TARGET})${el.overlay || el.overlayInset ? " including its stretched ::after" : ""}`,
        measure: {
          w: round1(hit.w),
          h: round1(hit.h),
          dimension: short ? "height" : "width",
          overlay: Boolean(el.overlay || el.overlayInset),
        },
        guides: [
          guide(el, "magenta"),
          guide(
            {
              x: el.x + el.w / 2 - Math.max(el.w, MIN_TARGET) / 2,
              y: el.y + el.h / 2 - Math.max(el.h, MIN_TARGET) / 2,
              w: Math.max(el.w, MIN_TARGET),
              h: Math.max(el.h, MIN_TARGET),
            },
            "green",
          ),
        ],
      }),
    );
  }
  return flags;
}
