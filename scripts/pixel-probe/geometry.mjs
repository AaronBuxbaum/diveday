// Arithmetic on the boxes a snapshot records.

export const left = (b) => b.x;
export const right = (b) => b.x + b.w;
export const top = (b) => b.y;
export const bottom = (b) => b.y + b.h;
export const round1 = (value) => Math.round(value * 10) / 10;

export function rectOf(el) {
  return [el.x, el.y, el.w, el.h];
}

export function union(rects) {
  let x1 = Number.POSITIVE_INFINITY;
  let y1 = Number.POSITIVE_INFINITY;
  let x2 = Number.NEGATIVE_INFINITY;
  let y2 = Number.NEGATIVE_INFINITY;
  for (const [x, y, w, h] of rects) {
    x1 = Math.min(x1, x);
    y1 = Math.min(y1, y);
    x2 = Math.max(x2, x + w);
    y2 = Math.max(y2, y + h);
  }
  if (!Number.isFinite(x1)) return null;
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Inside the border: where overflow clips and where a fill's corner nests. */
export function paddingBox(el) {
  const [bt, br, bb, bl] = el.bwl || el.bw || [0, 0, 0, 0];
  return { x: el.x + bl, y: el.y + bt, w: el.w - bl - br, h: el.h - bt - bb };
}

export function contentBox(el) {
  const pb = paddingBox(el);
  const [pt, pr, pbm, pl] = el.pad || [0, 0, 0, 0];
  return { x: pb.x + pl, y: pb.y + pt, w: pb.w - pl - pr, h: pb.h - pt - pbm };
}

export function overlapY(a, b) {
  return Math.min(bottom(a), bottom(b)) - Math.max(top(a), top(b));
}

export function overlapX(a, b) {
  return Math.min(right(a), right(b)) - Math.max(left(a), left(b));
}

export function rectsDiffer(a, b, tolerance = 0.5) {
  if (!a || !b) return false;
  return a.some((value, index) => Math.abs(value - b[index]) > tolerance);
}
