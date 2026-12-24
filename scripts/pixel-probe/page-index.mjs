// A snapshot as a tree a check can ask: what is visible, what holds it, and where its content starts.
import { CHECKS } from "./catalogue.mjs";
import { rectOf, union } from "./geometry.mjs";
import { signatureOf } from "./signatures.mjs";

/**
 * The index a check reads: parents, children, and the cached facts every
 * check would otherwise recompute.
 */
export function buildIndex(snapshot) {
  const els = snapshot.elements || [];
  const kids = els.map(() => []);
  for (const el of els) if (el.p >= 0 && kids[el.p]) kids[el.p].push(el.i);
  const sig = new Map();
  const sigOf = (el) => {
    if (!sig.has(el.i)) sig.set(el.i, signatureOf(el));
    return sig.get(el.i);
  };
  return { snapshot, els, kids, sigOf };
}

export function isVisible(el) {
  return !el.srOnly && el.vis !== "hidden" && el.op > 0.01 && el.w > 1 && el.h > 1;
}

export function isInFlow(el) {
  return el.pos !== "absolute" && el.pos !== "fixed";
}

export function isPainted(el) {
  return Boolean(el.bg || (el.bw || []).some((width) => width > 0) || el.shadow);
}

/** The background an element is seen against: its nearest painted ancestor's, else the page's. */
function backdropOf(ix, el) {
  let cursor = ix.els[el.p];
  while (cursor) {
    if (cursor.bg && cursor.op > 0.01) return cursor.bgc;
    cursor = ix.els[cursor.p];
  }
  return ix.snapshot.pageBg || "";
}

/**
 * Which of a box's edges a person can actually see, per axis: a fill that
 * differs from what is behind it or a shadow shows all four; otherwise only
 * a pair of borders shows an axis. A `bg-background` band on the background,
 * or a `border-t` rule, has no visible box to be centred in.
 */
export function visibleEdges(ix, el) {
  const fill = el.bg && el.op > 0.01 && el.bgc !== backdropOf(ix, el);
  if (fill || el.shadow) return { x: true, y: true };
  const [bt, br, bb, bl] = el.bw || [0, 0, 0, 0];
  return { x: br > 0 && bl > 0, y: bt > 0 && bb > 0 };
}

export function maxRadius(el) {
  return Math.max(...(el.rad || [0]));
}

/** Visible, in-flow children — the boxes that make up an element's content. */
export function flowKids(ix, el, { keepTiny = false } = {}) {
  return ix.kids[el.i]
    .map((i) => ix.els[i])
    .filter((kid) => isInFlow(kid) && !kid.srOnly && (keepTiny || isVisible(kid)));
}

/** Where an element's content actually is: its text and in-flow child boxes. */
export function contentBounds(ix, el) {
  const rects = [...(el.text || [])];
  for (const kid of flowKids(ix, el)) rects.push(rectOf(kid));
  return union(rects);
}

/** The nearest ancestor that paints, clips, or rounds — what a flag clusters under. */
function containerOf(ix, el) {
  let cursor = ix.els[el.p];
  while (cursor) {
    if (cursor.clips || isPainted(cursor) || maxRadius(cursor) > 0) return cursor;
    cursor = ix.els[cursor.p];
  }
  return null;
}

/** What a flag about this element carries: its signature and its container's. */
export function elementMeta(ix, el) {
  const container = containerOf(ix, el);
  return {
    i: el.i,
    sig: ix.sigOf(el),
    csig: container ? ix.sigOf(container) : "",
    cls: el.cls,
    label: el.label,
    container: container ? rectOf(container) : null,
  };
}

export function isControl(el) {
  if (!el.interactive || !isVisible(el)) return false;
  if (el.tag === "input") return !/^(checkbox|radio|range|color|file|hidden)$/.test(el.type);
  if (el.tag === "select" || el.tag === "textarea") return true;
  return isPainted(el) && el.h >= 20;
}

export function firstTextLine(ix, el, depth = 0) {
  if (el.text && el.text.length > 0) return { line: el.text[0], asc: el.asc, owner: el };
  if (depth > 4) return null;
  for (const kid of flowKids(ix, el)) {
    const found = firstTextLine(ix, kid, depth + 1);
    if (found) return found;
  }
  return null;
}

export function baselineOf(ix, el) {
  const found = firstTextLine(ix, el);
  if (!found?.asc) return null;
  return found.line[1] + found.asc[0];
}

export function textLineCount(ix, el, depth = 0) {
  let count = (el.text || []).length;
  if (depth > 4) return count;
  for (const kid of flowKids(ix, el)) count = Math.max(count, textLineCount(ix, kid, depth + 1));
  return count;
}

/**
 * How far below a stacked sibling the two edge walks read. One number for
 * both, so any word the content walk reads inside a painted box, the box walk
 * reaches that box too: the staff chrome's monogram tile sits six levels under
 * the header, and a box walk that stopped at four read the "BM" inside it
 * (23.8px) as the header's edge instead of the tile's own 16.
 */
const EDGE_DEPTH = 6;

/**
 * Where the eye puts an element's left edge: where its first word or icon
 * starts. A painted box with nothing inside it is its own edge. Two stacked
 * siblings "line up" when their content does — an active nav item's pill can
 * bleed past the column so long as its label does not.
 *
 * The answer depends on the depth it was asked from (past `EDGE_DEPTH` a box
 * is its own x), so the cache is keyed by both: keyed by element alone, an
 * outer stack that first reached `CompactDisclosureRow`'s `-mx-2` summary
 * seven levels down stored "the summary's x" (8px left of its caret), and the
 * row's own stack read that back as the row's edge.
 */
export function visualLeft(ix, el, cache = new Map(), depth = 0) {
  const key = `${el.i}:${depth}`;
  if (cache.has(key)) return cache.get(key);
  let value;
  if (el.replaced || depth > EDGE_DEPTH) value = el.x;
  else {
    const lefts = (el.text || []).map((line) => line[0]);
    for (const kid of flowKids(ix, el)) lefts.push(visualLeft(ix, kid, cache, depth + 1));
    value = lefts.length > 0 ? Math.min(...lefts) : el.x;
  }
  cache.set(key, value);
  return value;
}

/**
 * The leftmost painted box edge inside (or of) an element — a card, a chip,
 * a pill — that is not a full-width band, which has no edge to align.
 */
export function boxLeft(ix, el, span, depth = 0) {
  if (isPainted(el) && el.w < span - 2) return el.x;
  if (depth > EDGE_DEPTH) return null;
  let best = null;
  for (const kid of flowKids(ix, el)) {
    const edge = boxLeft(ix, kid, span, depth + 1);
    if (edge !== null && (best === null || edge < best)) best = edge;
  }
  return best;
}

export function makeFlag(ix, check, el, fields) {
  const container = el ? containerOf(ix, el) : null;
  return {
    check,
    severity: fields.severity || CHECKS[check].severity,
    el: el ? el.i : -1,
    sig: el ? ix.sigOf(el) : "",
    csig: container ? ix.sigOf(container) : "",
    cls: el ? el.cls : "",
    label: el ? el.label : "",
    rect: el ? rectOf(el) : fields.rect || null,
    msg: fields.msg,
    measure: fields.measure || {},
    guides: fields.guides || [],
  };
}

/** A guide: an outlined box drawn onto the crop, in document coordinates. */
export function guide(box, color) {
  const b = Array.isArray(box) ? { x: box[0], y: box[1], w: box[2], h: box[3] } : box;
  return { box: [b.x, b.y, b.w, b.h], color };
}

/** Is `inner` a descendant of `outer`? */
export function isAncestor(ix, outer, inner) {
  let cursor = ix.els[inner.p];
  while (cursor) {
    if (cursor.i === outer.i) return true;
    cursor = ix.els[cursor.p];
  }
  return false;
}
