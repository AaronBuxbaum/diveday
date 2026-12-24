// Counting what a run found: families, clusters, and what a person already settled.
import { MIN_TARGET } from "./catalogue.mjs";
import { paddingBox, right, round1 } from "./geometry.mjs";
import {
  buildIndex,
  firstTextLine,
  isControl,
  isPainted,
  isVisible,
  maxRadius,
  textLineCount,
  visualLeft,
} from "./page-index.mjs";
import { familyOf } from "./signatures.mjs";

/** Content-driven boxes (paragraphs, sections) have no "right" height to compare. */
function isCensusable(el) {
  if (!isVisible(el)) return false;
  if (isControl(el)) return true;
  if (isPainted(el) && el.w <= 240 && el.h <= 64 && (el.text || []).length <= 1) return true;
  return false;
}

/**
 * One capture's census: for each component family, the heights, insets,
 * radii and font sizes each of its signatures rendered at. The report merges
 * captures and looks for values 1–3px apart within one family.
 */
export function censusOf(snapshot) {
  const ix = buildIndex(snapshot);
  const families = {};
  const bump = (bucket, value) => {
    const key = String(round1(value));
    bucket[key] = (bucket[key] || 0) + 1;
  };
  for (const el of ix.els) {
    if (!isCensusable(el)) continue;
    const family = familyOf(el);
    const sig = ix.sigOf(el);
    families[family] ||= {};
    if (!families[family][sig]) {
      families[family][sig] = {
        h: {},
        pl: {},
        pt: {},
        r: {},
        fs: {},
        cls: el.cls.slice(0, 200),
        n: 0,
      };
    }
    const entry = families[family][sig];
    entry.n += 1;
    if (textLineCount(ix, el) <= 1) bump(entry.h, el.h);
    bump(entry.pl, el.pad[3] + (el.bwl || el.bw)[3]);
    bump(entry.pt, el.pad[0] + (el.bwl || el.bw)[0]);
    bump(entry.r, el.rad[0]);
    const text = firstTextLine(ix, el);
    if (text) bump(entry.fs, text.owner.fs);
  }
  // Full-width rows inside a painted container: where their content starts.
  const rows = {};
  const cache = new Map();
  for (const el of ix.els) {
    if (!isVisible(el) || el.h < MIN_TARGET) continue;
    const parent = ix.els[el.p];
    const host = parent && (isPainted(parent) ? parent : ix.els[parent.p]);
    if (!host || !isPainted(host) || maxRadius(host) <= 0) continue;
    const inner = paddingBox(host);
    if (Math.abs(el.x - inner.x) > 1 || Math.abs(right(el) - right(inner)) > 1) continue;
    const content = visualLeft(ix, el, cache) - host.x;
    const key = ix.sigOf(el);
    rows[key] ||= { insets: {}, host: ix.sigOf(host).slice(0, 120), n: 0 };
    rows[key].n += 1;
    bump(rows[key].insets, content);
  }
  return { families, rows };
}

/** One shared component's flaw is one line: check + signature + container. */
export function clusterKey(flag) {
  return `${flag.check}\u0000${flag.sig}\u0000${flag.csig}`;
}

/**
 * Whether a flag is one `scripts/pixel-probe-settled.json` has already judged
 * right. An entry names the check and either the exact signature or a
 * `classes` list every one of which the flag's class string must carry.
 * Contextual settlements additionally require freshly captured
 * evidence for their documented structure and geometry. Missing evidence or
 * an unknown context leaves the flag open; older signature entries are intact.
 */
export function settledEntryFor(flag, settled, record) {
  for (const entry of settled || []) {
    if (entry.check !== flag.check) continue;
    if (entry.signature && entry.signature !== flag.sig) continue;
    if (entry.container && entry.container !== flag.csig) continue;
    if (entry.classes) {
      const tokens = new Set(String(flag.cls || "").split(/\s+/));
      if (!entry.classes.every((token) => tokens.has(token))) continue;
    }
    if (entry.label && !String(flag.label || "").startsWith(entry.label)) continue;
    if (entry.captures && !entry.captures.includes(record?.capture)) continue;
    if (entry.context) {
      const evidence = record?.settlementContext;
      if (!entry.captures?.length || evidence?.version !== 1) continue;
      if (entry.context === "conditions-line-separator") {
        if (
          flag.check !== "ragged-edges" ||
          flag.measure?.strays?.length !== 1 ||
          flag.measure.strays[0].off !== -12 ||
          flag.measure.strays[0].sig !== flag.sig ||
          !evidence.conditionsLine?.some(
            (edge) =>
              edge.el === flag.el &&
              edge.mode === flag.measure.mode &&
              flag.measure.lefts?.includes(edge.mode - 12),
          )
        )
          continue;
      } else if (entry.context === "cert-check-step-icons") {
        if (
          flag.check !== "ragged-column" ||
          flag.measure?.child !== "svg.size-4" ||
          flag.measure.leftSpread !== 76 ||
          flag.measure.rightSpread !== 76 ||
          !evidence.certCheckSteps?.some(
            (step) =>
              step.el === flag.el &&
              step.xs.length === 3 &&
              flag.measure.xs?.length === 3 &&
              step.xs.every((x, index) => x === flag.measure.xs[index]),
          )
        )
          continue;
      } else if (entry.context === "recap-independent-panels") {
        if (
          flag.check !== "ragged-edges" ||
          flag.measure?.kind !== "headings" ||
          flag.measure.count !== 3 ||
          flag.measure.starts?.length !== 2 ||
          !evidence.recapPanelEdges?.some(
            (edge) =>
              edge.el === flag.el &&
              edge.starts.length === 2 &&
              edge.starts[1] - edge.starts[0] === 1 &&
              edge.starts.every((x, index) => x === flag.measure.starts[index]),
          )
        )
          continue;
      } else continue;
    }
    if (!entry.signature && !entry.classes && !entry.label && !entry.container) continue;
    return entry;
  }
  return null;
}

/**
 * Near-misses in a merged census: one family whose members render at values
 * 1–3px apart. Values further apart are a deliberate size step (a `boat`
 * control beside an `md` one), and equal values are the point.
 */
export function censusNearMisses(merged) {
  const out = [];
  for (const [family, sigs] of Object.entries(merged.families || {})) {
    for (const metric of ["h", "pl", "pt", "r"]) {
      const values = new Map();
      for (const [sig, entry] of Object.entries(sigs)) {
        for (const [value, count] of Object.entries(entry[metric] || {})) {
          const number = Number(value);
          if (!values.has(number)) values.set(number, { count: 0, sigs: new Set() });
          values.get(number).count += count;
          values.get(number).sigs.add(sig);
        }
      }
      const sorted = [...values.keys()].sort((a, b) => a - b);
      for (let index = 1; index < sorted.length; index += 1) {
        const diff = sorted[index] - sorted[index - 1];
        if (diff < 1 || diff > 3) continue;
        const a = values.get(sorted[index - 1]);
        const b = values.get(sorted[index]);
        out.push({
          family,
          metric,
          values: [sorted[index - 1], sorted[index]],
          counts: [a.count, b.count],
          sigs: [...new Set([...a.sigs, ...b.sigs])],
        });
      }
    }
  }
  return out;
}
