// A synthetic page: rows of boxes in the shape `collect.mjs` returns.

import { analyzeSnapshot } from "./analyze.mjs";

/**
 * The probe's judgement, driven by synthetic geometry.
 *
 * Every check has at least one case it must leave alone for each case it must
 * flag, because precision is this tool's main risk: a probe that keeps
 * flagging correct code gets ignored, and then it catches nothing. The
 * "leaves alone" cases are the correct shapes calibration found the first
 * version flagging — each says which.
 */

export const BASE = {
  cp: -1,
  tag: "div",
  role: "",
  type: "",
  cls: "",
  label: "",
  x: 0,
  y: 0,
  w: 100,
  h: 20,
  disp: "block",
  pos: "static",
  fd: "row",
  fw: "nowrap",
  jc: "normal",
  ai: "normal",
  as: "auto",
  ji: "normal",
  ac: "normal",
  ta: "start",
  va: "baseline",
  ws: "normal",
  gapR: 0,
  gapC: 0,
  pad: [0, 0, 0, 0],
  mar: [0, 0, 0, 0],
  bw: [0, 0, 0, 0],
  bwl: [0, 0, 0, 0],
  rad: [0, 0, 0, 0],
  ovx: "visible",
  ovy: "visible",
  clips: false,
  clipsX: false,
  clipsY: false,
  fs: 16,
  lh: 24,
  fwt: 400,
  bg: false,
  bgc: "rgba(0, 0, 0, 0)",
  shadow: false,
  op: 1,
  vis: "visible",
  transform: false,
  to: "clip",
  lc: 0,
  interactive: false,
  focusable: false,
  disabled: false,
  ariaHidden: false,
  inImg: false,
  overlay: null,
  overlayInset: null,
  pe: "auto",
  text: [],
  asc: null,
  pseudo: null,
  inProse: false,
  srOnly: false,
  replaced: false,
  sw: 0,
  sh: 0,
  cw: 0,
  ch: 0,
  heading: false,
  id: "",
  ti: null,
};

/** Build a snapshot from `[index, parent, props]` rows, filling every field. */
export function page(rows, doc = {}) {
  const elements = rows.map(([i, p, props]) => {
    const el = { ...BASE, i, p, ...props };
    if (props.bw && !props.bwl) el.bwl = props.bw;
    return el;
  });
  const width = doc.width ?? 1280;
  return {
    url: "http://127.0.0.1/",
    path: "/",
    viewport: { width, height: 800 },
    dpr: 1,
    doc: { width, height: 3000, scrollWidth: doc.scrollWidth ?? width, clippedScrollWidth: width },
    pageBg: "rgb(245, 245, 247)",
    truncated: false,
    elements,
  };
}

export function flagsOf(snapshot, check, options = {}) {
  return analyzeSnapshot(snapshot, { checks: [check], ...options }).filter(
    (flag) => flag.check === check,
  );
}
