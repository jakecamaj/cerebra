'use strict';
/*
 * Cerebra: an Obsidian vault as a rotating 3D hologram of a brain, spine and beating heart.
 *
 *  - The brain, cerebellum, brainstem, spinal cord, every vertebra and the spinal nerves are built
 *    from ~160,000 white points (gyri, fissures, folia, vertebral bodies, discs, arches, processes).
 *  - A coloured, beating heart in front of the spine holds the "second main note", with the aorta
 *    running down the spine and the carotids up to the brain.
 *  - "Spread out" pulls everything apart into an exploded view so the notes are easy to read.
 *  - The Main Note glows at the core of the brain. Notes linked to it fill the brain in 3D, nearer
 *    the core the fewer links away they are; linked branches stay together.
 *  - Spine notes (by default: notes not linked to the Main Note) sit on the vertebrae in creation
 *    order, so the spine fills as you create notes. Overflow goes out along the spinal nerves.
 *  - New notes are born at the base of the spine and travel up the cord.
 *
 * Plain CommonJS, no build step. Rendering is a hand-written point splatter into an ImageData
 * buffer (fast enough for ~100k points per frame) plus canvas vector drawing for notes and links.
 * Anatomy3D, computeLayout3D and HoloRenderer don't touch the Obsidian API, so they can be tested
 * in a plain browser page.
 */
const obsidian = require('obsidian');

const VIEW_TYPE = 'brain-graph-view';
const TAU = Math.PI * 2;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

const DEFAULT_NAME = 'Cerebra';
const DEFAULT_SETTINGS = {
  displayName: DEFAULT_NAME,
  mainNote: '',
  spineMode: 'disconnected',
  spineFolders: '',
  spineNewestCount: 10,
  spineOrder: 'created',
  excludeFolders: '',
  tint: 'white',
  detail: 1,
  glow: 1,
  brightness: 1,
  autoRotate: true,
  rotateSpeed: 1,
  scanLine: true,
  showHeart: true,
  heartNote: '',
  heartColor: '#ff2d55',
  veinColor: '#3d7bff',
  heartBeat: true,
  heartRate: 64,
  showRibs: true,
  showOrgans: true,
  organNotes: true,
  showNerves: true,
  showArms: true,
  showLegs: true,
  armNotes: true,
  armCount: 8,
  labels: 'smart',
  nodeScale: 1,
  pulses: true,
  pulseRate: 1,
  breathing: true,
  anatomyLabels: true,
  vertebraLabels: true,
  birthAnimation: true,
  openInNewTab: false,
  initialFit: 'all',
  respectReducedMotion: true,
};

/* ------------------------------------------------------------------ helpers */

function hashStr(s) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}
function mulberry(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const easeInOut = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const easeOutBack = (t) => { const c1 = 1.70158, c3 = c1 + 1; return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2); };

function crPt(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  return [f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])];
}
function splineClosed(pts, seg) {
  const out = [], n = pts.length;
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    for (let j = 0; j < seg; j++) out.push(crPt(p0, p1, p2, p3, j / seg));
  }
  return out;
}
function splineOpen(pts, seg) {
  const ext = [pts[0], ...pts, pts[pts.length - 1]], out = [];
  for (let i = 0; i < ext.length - 3; i++) {
    for (let j = 0; j < seg; j++) out.push(crPt(ext[i], ext[i + 1], ext[i + 2], ext[i + 3], j / seg));
  }
  out.push(pts[pts.length - 1]);
  return out;
}
function pointInPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
function rayDist(cx, cy, dx, dy, poly) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const ax = poly[j][0], ay = poly[j][1], ex = poly[i][0] - ax, ey = poly[i][1] - ay;
    const den = dx * ey - dy * ex;
    if (Math.abs(den) < 1e-9) continue;
    const wx = ax - cx, wy = ay - cy;
    const t = (wx * ey - wy * ex) / den;
    const s = (wx * dy - wy * dx) / den;
    if (t > 1e-6 && s >= 0 && s <= 1 && t < best) best = t;
  }
  return best === Infinity ? 0 : best;
}
function distToPolyline(x, y, line) {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const t = clamp(((x - a[0]) * ex + (y - a[1]) * ey) / (ex * ex + ey * ey || 1), 0, 1);
    const d = Math.hypot(x - (a[0] + ex * t), y - (a[1] + ey * t));
    if (d < best) best = d;
  }
  return best;
}
/** 3D value noise (smooth, seeded). */
function makeNoise(seed) {
  const r = mulberry(seed);
  const p = new Uint16Array(512), v = new Float32Array(256);
  for (let i = 0; i < 256; i++) { p[i] = i; v[i] = r(); }
  for (let i = 255; i > 0; i--) { const j = Math.floor(r() * (i + 1)); const t = p[i]; p[i] = p[j]; p[j] = t; }
  for (let i = 0; i < 256; i++) p[i + 256] = p[i];
  const fade = (t) => t * t * (3 - 2 * t);
  const h = (x, y, z) => v[p[p[p[x] + y] + z]];
  return (x, y, z) => {
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    const fx = fade(x - X), fy = fade(y - Y), fz = fade(z - Z);
    const x0 = X & 255, y0 = Y & 255, z0 = Z & 255, x1 = (x0 + 1) & 255, y1 = (y0 + 1) & 255, z1 = (z0 + 1) & 255;
    const a = lerp(lerp(h(x0, y0, z0), h(x1, y0, z0), fx), lerp(h(x0, y1, z0), h(x1, y1, z0), fx), fy);
    const b = lerp(lerp(h(x0, y0, z1), h(x1, y0, z1), fx), lerp(h(x0, y1, z1), h(x1, y1, z1), fx), fy);
    return lerp(a, b, fz);
  };
}
const _colorCtx = (typeof document !== 'undefined') ? document.createElement('canvas').getContext('2d') : null;
function parseColor(color) {
  let r = 255, g = 255, b = 255;
  if (_colorCtx) {
    _colorCtx.fillStyle = '#ffffff';
    _colorCtx.fillStyle = color;
    const s = _colorCtx.fillStyle;
    if (s[0] === '#') { r = parseInt(s.slice(1, 3), 16); g = parseInt(s.slice(3, 5), 16); b = parseInt(s.slice(5, 7), 16); }
    else { const m = s.match(/[\d.]+/g); if (m) { r = +m[0]; g = +m[1]; b = +m[2]; } }
  }
  return [r, g, b];
}
function cssVar(name, fallback) {
  try { const v = getComputedStyle(document.body).getPropertyValue(name).trim(); return v || fallback; } catch (e) { return fallback; }
}
function tintRGB(name) {
  if (name === 'silver') return [205, 222, 255];
  if (name === 'blue') return [90, 170, 255];
  if (name === 'green') return [110, 255, 140];
  if (name === 'amber') return [255, 180, 80];
  if (name === 'accent') {
    const [r, g, b] = parseColor(cssVar('--interactive-accent', '#a0a0ff'));
    // keep it light: blend the accent towards white
    return [Math.round(lerp(r, 255, 0.35)), Math.round(lerp(g, 255, 0.35)), Math.round(lerp(b, 255, 0.35))];
  }
  return [255, 255, 255];
}
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul3 = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len3 = (a) => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a) => { const l = len3(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
function spline3(pts, seg) {
  const ext = [pts[0], ...pts, pts[pts.length - 1]], out = [];
  const f = (a, b, c, d, t) => { const t2 = t * t, t3 = t2 * t; return 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3); };
  for (let i = 0; i < ext.length - 3; i++) {
    for (let j = 0; j < seg; j++) {
      const t = j / seg, A = ext[i], B = ext[i + 1], C = ext[i + 2], D = ext[i + 3];
      out.push([f(A[0], B[0], C[0], D[0], t), f(A[1], B[1], C[1], D[1], t), f(A[2], B[2], C[2], D[2], t)]);
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}
/** Cumulative lengths along a 3D polyline. */
function polyCum(pts) {
  const c = [0];
  for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + len3(sub3(pts[i], pts[i - 1])));
  return c;
}
/** Point and unit tangent at distance d along a 3D polyline (cum from polyCum). */
function polyAt(pts, cum, d) {
  let lo = 1, hi = pts.length - 1;
  while (lo < hi) { const m = (lo + hi) >> 1; if (cum[m] < d) lo = m + 1; else hi = m; }
  const a = pts[lo - 1], b = pts[lo], f = clamp((d - cum[lo - 1]) / ((cum[lo] - cum[lo - 1]) || 1), 0, 1);
  return { p: lerp3(a, b, f), t: norm3(sub3(b, a)) };
}
/** Exploded-view easing with a small overshoot. Input: local progress 0..1. */
function exEase(e) { if (e <= 0) return 0; if (e >= 1) return 1; const t = e - 1; return 1 + 2.2 * t * t * t + 1.2 * t * t; }
/**
 * The "second main note" for the heart: the note (other than the Main Note) with the most linked
 * notes that are smaller than it (have fewer links), then the most links, then by name.
 */
function pickHeart(nodes, adj, mainId) {
  let best = null, bs = -1, bd = 0;
  const deg = (id) => (adj.get(id) || new Set()).size;
  for (const id of nodes.keys()) {
    if (id === mainId) continue;
    const d = deg(id);
    if (d === 0) continue;
    let smaller = 0;
    for (const o of adj.get(id)) if (deg(o) < d) smaller++;
    const better = smaller > bs || (smaller === bs && d > bd) ||
      (smaller === bs && d === bd && best && (nodes.get(id).name || id).toLowerCase() < (nodes.get(best).name || best).toLowerCase());
    if (better) { best = id; bs = smaller; bd = d; }
  }
  return best;
}
/** The organs that hold notes, in order of importance after the heart. */
const ORGANS = [['lungR', 'Right lung'], ['lungL', 'Left lung'], ['liver', 'Liver'], ['stomach', 'Stomach'], ['kidneyR', 'Right kidney'], ['kidneyL', 'Left kidney'], ['intestines', 'Intestines']];
const ORGAN_NAMES = Object.fromEntries(ORGANS);
const ORGAN_ALIASES = {
  lung: 'lungR', lungs: 'lungR', 'right lung': 'lungR', 'right-lung': 'lungR', 'left lung': 'lungL', 'left-lung': 'lungL',
  liver: 'liver', stomach: 'stomach', kidney: 'kidneyR', kidneys: 'kidneyR', 'right kidney': 'kidneyR', 'right-kidney': 'kidneyR',
  'left kidney': 'kidneyL', 'left-kidney': 'kidneyL', intestines: 'intestines', intestine: 'intestines', gut: 'intestines',
};
/**
 * Notes for the organs: after the Main Note and the heart, the notes linked to the most smaller notes
 * (at least 2), most important first. fixed: Map organ -> note chosen by frontmatter.
 */
function pickOrgans(nodes, adj, mainId, heartId, fixed) {
  const out = new Map(fixed || []);
  const used = new Set([mainId, heartId, ...out.values()]);
  const deg = (id) => (adj.get(id) || new Set()).size;
  const name = (id) => (nodes.get(id).name || id).toLowerCase();
  const ranked = [];
  for (const id of nodes.keys()) {
    if (used.has(id)) continue;
    const d = deg(id);
    let smaller = 0;
    for (const o of adj.get(id) || []) if (deg(o) < d) smaller++;
    if (smaller >= 2) ranked.push({ id, smaller, d });
  }
  ranked.sort((a, b) => b.smaller - a.smaller || b.d - a.d || (name(a.id) < name(b.id) ? -1 : 1));
  for (const [key] of ORGANS) {
    if (out.has(key)) continue;
    const nx = ranked.shift();
    if (!nx) break;
    out.set(key, nx.id);
  }
  return out;
}
/**
 * Notes for the arms. Right arm: notes you opened lately (Obsidian's recent files, newest first).
 * Left arm: notes you changed lately (edited at least a minute after they were made), newest first.
 */
function pickArms(nodes, recentOpen, taken, count) {
  const used = new Set(taken), right = [], left = [];
  for (const id of recentOpen || []) {
    if (right.length >= count) break;
    if (nodes.has(id) && !used.has(id)) { right.push(id); used.add(id); }
  }
  const changed = [...nodes.values()].filter((n) => !used.has(n.id) && n.mtime - n.ctime > 60000).sort((a, b) => b.mtime - a.mtime);
  for (const n of changed) { if (left.length >= count) break; left.push(n.id); }
  return { right, left };
}
const rgbaStr = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${clamp(a, 0, 1).toFixed(3)})`;

const REGION_NAMES = {
  core: 'Core (Main Note)', frontal: 'Frontal lobe', parietal: 'Parietal lobe', temporal: 'Temporal lobe',
  occipital: 'Occipital lobe', cerebellum: 'Cerebellum', spine: 'Spinal cord', nerve: 'Spinal nerve', heart: 'Heart',
  rib: 'Rib cage', arm: 'Arm', ...ORGAN_NAMES,
};

/* ------------------------------------------------------------------ anatomy */

/**
 * Model space (units ≈ 0.18 mm): x = back(+)/front(-), y = down(+), z = left/right.
 * The brain faces -x. Sagittal outlines are reused from the 2D version; the 3D volume comes from
 * scaling a unit sphere so its side profile matches the outline and its half-width is W.
 */
class Anatomy3D {
  constructor() {
    this.C = [10, -40, 0];
    this.W = 330;
    const cerebrumCtrl = [
      [-470, -20], [-458, -120], [-404, -214], [-312, -286], [-190, -332], [-50, -350], [90, -344], [220, -314],
      [330, -260], [415, -182], [462, -88], [472, 8], [448, 78], [392, 112], [306, 126], [222, 140], [150, 158],
      [60, 176], [-40, 176], [-128, 158], [-192, 122], [-214, 74], [-252, 84], [-332, 96], [-420, 70],
    ];
    const placementCtrl = [
      [-470, -20], [-458, -120], [-404, -214], [-312, -286], [-190, -332], [-50, -350], [90, -344], [220, -314],
      [330, -260], [415, -182], [462, -88], [472, 8], [456, 96], [462, 192], [420, 242], [334, 262], [256, 248],
      [204, 206], [150, 168], [60, 176], [-40, 176], [-128, 158], [-192, 122], [-214, 74], [-252, 84], [-332, 96], [-420, 70],
    ];
    this.cerebrum = splineClosed(cerebrumCtrl, 10);
    this.placement = splineClosed(placementCtrl, 10);
    this.rC = this.radiusTable(this.cerebrum);
    this.rP = this.radiusTable(this.placement);
    this.cerebellumC = [335, 186, 0];
    this.cerebellumR = [122, 70, 178];
    this.stemTop = [150, 112, 0];
    this.stemBottom = [189, 300, 0];
    this.lines = {
      lateral: splineOpen([[-216, 74], [-150, 44], [-60, 14], [40, -8], [120, -38], [176, -86]], 6),
      central: splineOpen([[56, -346], [38, -282], [22, -214], [30, -150], [4, -92], [-20, -34]], 6),
      parietoOccipital: splineOpen([[350, -254], [334, -190], [350, -126]], 6),
      superiorTemporal: splineOpen([[-176, 96], [-84, 66], [20, 50], [112, 28], [186, -6], [246, -24]], 6),
      precentral: splineOpen([[-6, -348], [-18, -272], [-34, -196], [-38, -124], [-64, -46]], 6),
      postcentral: splineOpen([[112, -338], [98, -262], [82, -192], [90, -130], [66, -66]], 6),
      superiorFrontal: splineOpen([[-74, -258], [-150, -268], [-236, -238], [-322, -186], [-388, -120]], 6),
      inferiorFrontal: splineOpen([[-76, -148], [-160, -156], [-250, -126], [-338, -84], [-404, -36]], 6),
      intraparietal: splineOpen([[118, -204], [196, -214], [272, -176], [340, -134], [384, -98]], 6),
    };
    this.buildSpine();
    this.buildExplode();
    this.buildHeartFrame();
    this.buildRibs();
    this.buildOrgans();
    this.buildArms();
    this.buildLegs();
  }
  /* ----- exploded view: where every part goes when the view is spread out ----- */
  buildExplode() {
    this.exGap = 46;          // extra gap opened between neighbouring vertebrae
    this.exSpineBase = 420;   // how far the whole spine drops away from the brain
    this.exStem = [70, 260, 0];
    this.exCerebellum = [380, 190, 0];
    this.exLobe = 270;        // how far each lobe moves out from the core
    this.exSide = 380;        // how far the two hemispheres move apart
    this.exLobeDir = { frontal: [-0.88, -0.38], parietal: [0.3, -0.95], occipital: [0.98, -0.1], temporal: [-0.4, 0.92] };
  }
  vertebraIndexAt(s) {
    const V = this.vertebrae;
    if (s <= 0) return 0;
    for (let i = 0; i < V.length; i++) if (s < V[i].s1) return i;
    return V.length - 1;
  }
  spineShift(s) {
    const i = this.vertebraIndexAt(s), v = this.vertebrae[i];
    const frac = clamp((s - v.s0) / v.len, 0, 1);
    return [0, this.exSpineBase + (i + frac) * this.exGap, 0];
  }
  spineDelay(s) { return 0.16 + this.vertebraIndexAt(s) * 0.013; }
  lobeOffset(lobe, side) {
    const d = this.exLobeDir[lobe] || this.exLobeDir.occipital;
    const m = this.exLobe * (lobe === 'temporal' ? 0.85 : 1);
    return [d[0] * m, d[1] * m, side * this.exSide];
  }
  /* ----- heart: sits in front of the thoracic spine (about T6), apex down, forward and left ----- */
  buildHeartFrame() {
    const vi = Math.max(0, this.vertebrae.findIndex((x) => x.label === 'T6'));
    const v = this.vertebrae[vi];
    const C = [v.x + v.q.ax * 195, v.y + v.q.ay * 195 + 10, 22];
    const u = norm3([-0.55, 0.75, 0.35]);
    const pv = norm3(cross3(u, [0, 0, 1])); // points backwards (towards the spine)
    const pw = cross3(u, pv);              // points to the right side (-z)
    const Lh = 245;
    const B = add3(C, mul3(u, -100));
    const sh = this.spineShift(v.s);
    this.heart = { C, B, u, v: pv, w: pw, Lh, s: v.s, off: [sh[0] - 430, sh[1] - 40, 120], apex: add3(B, mul3(u, Lh)) };
  }
  /* ----- rib cage: 12 pairs of ribs on T1–T12, their costal cartilages and the sternum ----- */
  buildRibs() {
    const V = this.vertebrae, T = (k) => V.find((x) => x.label === 'T' + k);
    const t2 = T(2), t6 = T(6), t9 = T(9);
    const S0 = [t2.x - 300, t2.y + 24], S1 = [t9.x - 372, t9.y + 17]; // top of the sternum and bottom of its body
    const sx = (y) => S0[0] + ((S1[0] - S0[0]) * (y - S0[1])) / (S1[1] - S0[1]);
    const attachY = (k) => (k === 1 ? S0[1] + 15 : S0[1] + 60 + (k - 2) * 45);
    const halfW = [120, 175, 215, 245, 265, 278, 285, 288, 285, 275, 255, 230];
    const y7 = attachY(7);
    this.ribs = [];
    for (let k = 1; k <= 12; k++) {
      const v = T(k), vi = V.indexOf(v), b = halfW[k - 1], xBack = v.x + 40;
      for (const side of [-1, 1]) {
        let phiE, xE = null, yE, target = null;
        if (k <= 7) { // true ribs: cartilage straight to the sternum
          phiE = 0.8 * Math.PI;
          const ya = attachY(k);
          target = [sx(ya), ya, side * 16];
          xE = target[0] + 34 + 4 * k;
          yE = ya + lerp(-5, 55, (k - 1) / 6);
        } else if (k <= 10) { // false ribs: cartilage joins the rib above (the costal margin)
          phiE = 0.86 * Math.PI;
          const j = k - 7, ty = y7 + 30 + j * 30;
          target = [sx(y7) + j * 28, ty, side * (20 + j * 38)];
          xE = target[0] + 45;
          yE = ty + 70;
        } else { // floating ribs
          phiE = (k === 11 ? 0.6 : 0.45) * Math.PI;
          yE = v.y + (k === 11 ? 100 : 80);
        }
        const om = 1 - Math.cos(phiE);
        const a = xE != null ? (xBack - xE) / om : k === 11 ? 170 : 150;
        const xc = xBack - a, D = (yE - v.y) / (om / 2);
        const at = (phi) => [xc + a * Math.cos(phi), v.y + (D * (1 - Math.cos(phi))) / 2, side * b * Math.sin(phi)];
        const bone = [[v.x - 6, v.y - 6, side * 22], [v.x + 20, v.y - 3, side * 46]];
        for (let phi = 0.12 * Math.PI; phi < phiE - 1e-6; phi += 0.02 * Math.PI) bone.push(at(phi));
        bone.push(at(phiE));
        let cart = null;
        if (target) {
          const E = bone[bone.length - 1];
          cart = spline3([E, [lerp(E[0], target[0], 0.55) - 8, lerp(E[1], target[1], 0.45), side * lerp(Math.abs(E[2]), Math.abs(target[2]), 0.62)], target], 8);
        }
        const sh = this.spineShift(v.s);
        // spread out: each rib stays with its vertebra and the cage opens forwards and sideways
        const off = (p) => [sh[0] + (p[0] - v.x) * 0.45, sh[1], sh[2] + p[2] * 0.55];
        const cum = polyCum(bone), L = cum[cum.length - 1];
        const slots = (k > 10 ? [0.45, 0.85] : [0.3, 0.55, 0.8]).map((f) => polyAt(bone, cum, f * L).p);
        this.ribs.push({ k, side, v, vi, bone, cart, off, dl: this.spineDelay(v.s) + 0.03, slots });
      }
    }
    // spots for notes: the first spot of every rib from the top down (right, then left), then the second, then the third
    this.ribSlots = [];
    for (let j = 0; j < 3; j++) this.ribs.forEach((rib, i) => { if (rib.slots[j]) this.ribSlots.push({ rib: i, j, p: rib.slots[j] }); });
    const ys = [1, 2, 3, 4, 5, 6, 7].map(attachY);
    const shY = (y) => { // the drop of the rib that joins the sternum at height y, so the sternum stays with its ribs
      let k = 0;
      while (k < 5 && y > ys[k + 1]) k++;
      const f = clamp((y - ys[k]) / (ys[k + 1] - ys[k]), 0, 1);
      return lerp(this.spineShift(T(k + 1).s)[1], this.spineShift(T(k + 2).s)[1], f);
    };
    this.sternum = {
      top: S0[1], bot: S1[1] + 70, x: sx,
      halfW: (y) => {
        const t = (y - S0[1]) / (S1[1] - S0[1]);
        return t < 0.18 ? lerp(32, 20, t / 0.18) : t <= 1 ? lerp(21, 26, (t - 0.18) / 0.82) : lerp(13, 3, clamp((t - 1) / 0.22, 0, 1));
      },
      off: (p) => [(p[0] - t6.x) * 0.45, shY(p[1]), p[2] * 0.55],
      dl: this.spineDelay(t6.s) + 0.03,
    };
  }
  /* ----- organs: where each sits, where its note goes, and where it moves when spread out ----- */
  buildOrgans() {
    const V = this.vertebrae, T = (l) => V.find((x) => x.label === l);
    const t5 = T('T5'), t6 = T('T6'), t10 = T('T10'), t11 = T('T11'), t12 = T('T12'), l1 = T('L1'), l3 = T('L3');
    const sh = (v) => this.spineShift(v.s);
    this.lungC = (side) => [t6.x - 150, t6.y + 10, side * 150];
    // the dome of the diaphragm under the lungs and heart (lower towards the back)
    this.lungBaseY = (x, z) => t6.y + 205 + (x - (t6.x - 150)) * 0.22 - 45 * Math.exp(-(((Math.abs(z) - 150) / 100) ** 2));
    this.liverC = [t11.x - 175, t11.y + 25, -85];
    this.cardia = [t11.x - 95, t11.y + 15, 42];
    this.gutBase = [l3.x - 240, l3.y, 0];
    const mk = (key, C, off, dl, v, label) => ({ key, name: ORGAN_NAMES[key], C, off, dl, s: v.s, label });
    const lc = this.liverC, cd = this.cardia, gb = this.gutBase;
    this.organs = [
      mk('lungR', [t6.x - 175, t6.y - 40, -170], [-140, sh(t5)[1] - 60, -300], 0.22, t5, ['LUNGS', t6.x - 260, t6.y - 170, -250]),
      mk('lungL', [t6.x - 175, t6.y - 40, 175], [-140, sh(t5)[1] - 60, 300], 0.22, t5, null),
      mk('liver', [lc[0] + 15, lc[1] - 5, -120], [-260, sh(t11)[1] + 40, -300], 0.25, t11, ['LIVER', lc[0] - 150, lc[1] + 80, -220]),
      mk('stomach', [cd[0] - 130, cd[1] + 70, 115], [-330, sh(t12)[1] + 40, 270], 0.27, t12, ['STOMACH', cd[0] - 250, cd[1] + 150, 190]),
      mk('kidneyR', [l1.x - 12, l1.y + 45, -128], [150, sh(l1)[1] + 30, -330], 0.3, l1, null),
      mk('kidneyL', [l1.x - 12, l1.y + 20, 128], [150, sh(l1)[1] + 30, 330], 0.3, l1, ['KIDNEYS', l1.x + 10, l1.y + 160, 175]),
      mk('intestines', [gb[0], gb[1] + 30, 0], [-380, sh(l3)[1] + 140, -20], 0.33, l3, ['INTESTINES', gb[0] - 150, gb[1] + 210, 0]),
    ];
    this.organMap = new Map(this.organs.map((o) => [o.key, o]));
    this.diaphragmOff = [-120, sh(t10)[1] - 20, 0];
  }
  /**
   * Scatter points over a tube along a 3D polyline. dens: points per unit length. rFn(f): radius.
   * bFn(f, u, ang, d): brightness (0 skips). flat: a flat band (ribs) instead of a round tube.
   * fix(q): optional, may move a point (or return null to drop it).
   */
  tubeCloud(pts, dens, rFn, bFn, add, rand, flat, fix) {
    const cum = polyCum(pts), L = cum[cum.length - 1] || 1;
    const n = Math.round(L * dens);
    for (let i = 0; i < n; i++) {
      const d = rand() * L, f = d / L;
      const { p, t } = polyAt(pts, cum, d);
      let n1 = sub3([0, 1, 0], mul3(t, t[1]));
      if (len3(n1) < 0.25) n1 = sub3([1, 0, 0], mul3(t, t[0]));
      n1 = norm3(n1);
      const n2 = cross3(t, n1), r = rFn(f);
      let q, u, ang;
      if (flat) { u = rand() * 2 - 1; q = add3(p, add3(mul3(n1, u * r), mul3(n2, (rand() * 2 - 1) * 0.35 * r))); }
      else { ang = rand() * TAU; u = Math.cos(ang); q = add3(p, add3(mul3(n1, u * r), mul3(n2, Math.sin(ang) * r))); }
      if (fix) { q = fix(q); if (!q) continue; }
      const b = bFn(f, u, ang, d);
      if (b > 0) add(q[0], q[1], q[2], b);
    }
    return L;
  }
  /** Lungs with their bronchial trees, windpipe, gullet, diaphragm, liver, stomach, kidneys and intestines. */
  buildOrganCloud(add, setG, rand, D) {
    const randDir = () => { const uz = rand() * 2 - 1, ph = rand() * TAU, r = Math.sqrt(1 - uz * uz); return [r * Math.cos(ph), r * Math.sin(ph), uz]; };
    const org = (k) => this.organMap.get(k);
    const Tv = (l) => this.vertebrae.find((x) => x.label === l);
    const sp = (s, ant, z) => { const q = this.spineAt(s); return [q.x + q.ax * ant, q.y + q.ay * ant, z]; };
    const sOfY = (y) => clamp(y - this.stemBottom[1], 0, this.spineLength);
    const H = this.heart;
    const t5 = Tv('T5'), t6 = Tv('T6'), t10 = Tv('T10'), l1 = Tv('L1');
    const below = (q) => { const yb = this.lungBaseY(q[0], q[2]) + 14; return q[1] < yb ? [q[0], yb + rand() * 3, q[2]] : q; };
    /* lungs */
    const carina = sp(t5.s, 105, 0);
    const trachOff = this.spineShift(sOfY(carina[1]));
    for (const side of [-1, 1]) {
      const O = org(side < 0 ? 'lungR' : 'lungL'), c = this.lungC(side);
      setG(() => O.off, O.dl);
      const n = Math.round(7000 * D);
      for (let i = 0; i < n; i++) {
        const [ux, uy, uz] = randDir();
        const top = uy < 0;
        const hf = top ? 0.6 + 0.4 * (1 + uy) : 1; // narrower towards the apex
        const zf = uz * side < 0 ? 0.72 : 1;    // flatter inner face
        const x = c[0] + ux * 168 * hf, z = c[2] + uz * 112 * hf * zf;
        let y = c[1] + uy * (top ? 270 : 230);
        const base = this.lungBaseY(x, z);
        if (y > base) y = base - rand() * 3; // the base rests on the diaphragm
        if (H && len3(sub3([x, y, z], H.C)) < 150) continue; // room for the heart
        let b = 0.12 + rand() * 0.06;
        if (Math.abs(y - c[1] + (x - c[0]) * 0.9 - 40) < 6) b = 0.42; // oblique fissure between the lobes
        if (side < 0 && x < c[0] && Math.abs(y - (c[1] - 30)) < 5) b = 0.38; // horizontal fissure (right lung)
        add(x, y, z, b);
      }
      // main bronchus from the carina, then a branching bronchial tree
      const hil = [t6.x - 120, t5.y + 35, side * 72];
      setG((x, y, z) => lerp3(trachOff, O.off, clamp(Math.abs(z) / 72, 0, 1)), O.dl);
      this.tubeCloud([carina, hil], 2.4 * D, () => 9, () => 0.36, add, rand);
      setG(() => O.off, O.dl);
      const inside = (p) => ((p[0] - c[0]) / 168) ** 2 + ((p[1] - c[1]) / 250) ** 2 + ((p[2] - c[2]) / 112) ** 2 < 0.75;
      const branch = (p, dir, len, r, gen) => {
        const end = add3(p, mul3(dir, len));
        this.tubeCloud([p, end], (0.55 + r * 0.25) * D, () => r, () => 0.34 - gen * 0.05, add, rand);
        if (gen >= 2) return;
        for (let k = 0; k < 3; k++) {
          let nd = add3(mul3(dir, 0.6), mul3(randDir(), 0.75));
          if (!inside(end)) nd = add3(nd, mul3(norm3(sub3(c, end)), 0.9));
          branch(end, norm3(nd), len * 0.68, r * 0.68, gen + 1);
        }
      };
      branch(hil, norm3([-0.25, -0.75, side * 0.45]), 95, 6.5, 0);
      branch(hil, norm3([-0.7, 0.15, side * 0.5]), 85, 6, 0);
      branch(hil, norm3([0.25, 0.8, side * 0.35]), 110, 6.5, 0);
    }
    /* windpipe with its cartilage rings, larynx, and the gullet down to the stomach */
    setG((x, y) => this.spineShift(sOfY(y)), (x, y) => this.spineDelay(sOfY(y)));
    const tr = [];
    for (let s = 110; s < t5.s; s += 30) tr.push(sp(s, lerp(88, 105, (s - 110) / (t5.s - 110)), 0));
    tr.push(carina);
    this.tubeCloud(tr, 2.2 * D, () => 15, (f, u, ang, d) => (Math.cos(ang) > 0.55 ? 0.07 : d % 16 < 4.5 ? 0.5 : 0.13), add, rand);
    const lx = sp(92, 86, 0);
    for (let i = 0; i < 700 * D; i++) { const [ux, uy, uz] = randDir(); add(lx[0] + ux * 24, lx[1] + uy * 26, uz * 26, Math.abs(uy) > 0.85 ? 0.4 : 0.2); }
    const es = [];
    for (let s = 110; s <= t10.s; s += 50) es.push(sp(s, 48, lerp(0, 24, (s - 110) / (t10.s - 110))));
    es.push(this.cardia);
    this.tubeCloud(es, 0.9 * D, () => 9, () => 0.12, add, rand);
    /* diaphragm: two domes under the lungs and heart */
    setG(() => this.diaphragmOff, 0.24);
    for (let i = 0; i < 3200 * D; i++) {
      const x = -150 + rand() * 400, z = -285 + rand() * 570;
      const e = ((x - 50) / 200) ** 2 + (z / 285) ** 2;
      if (e > 1 || (Math.abs(z) < 50 && x > 140)) continue;
      add(x + (rand() - 0.5) * 4, this.lungBaseY(x, z) + 9 + (rand() - 0.5) * 4, z, e > 0.88 ? 0.3 : 0.07);
    }
    /* liver: a wedge under the right dome, thick on the right, thin on the left */
    const LV = org('liver'), lc = this.liverC;
    setG(() => LV.off, LV.dl);
    for (let i = 0; i < 5500 * D; i++) {
      const [ux, uy, uz] = randDir();
      const thick = 0.42 + (0.58 * (1 - uz)) / 2;
      const x = lc[0] + ux * 140, z = lc[2] + uz * 175;
      const q = below([x, lc[1] + uy * 82 * thick * (uy > 0 ? 0.75 : 1), z]);
      add(q[0], q[1], q[2], Math.abs(z - (lc[2] + 70)) < 5 && uy < 0 ? 0.36 : 0.11 + rand() * 0.05);
    }
    for (let i = 0; i < 400 * D; i++) { const [ux, uy, uz] = randDir(); add(lc[0] - 95 + ux * 16, lc[1] + 55 + uy * 28, lc[2] + 55 + uz * 16, 0.24); } // gallbladder
    /* stomach: a J-shaped bag from the gullet to the pylorus, with folds */
    const SO = org('stomach'), cd = this.cardia;
    setG(() => SO.off, SO.dl);
    const stPath = spline3([cd, [cd[0] - 25, cd[1] - 35, 100], [cd[0] - 90, cd[1] + 15, 140], [cd[0] - 150, cd[1] + 75, 120], [cd[0] - 180, cd[1] + 120, 55], [cd[0] - 170, cd[1] + 125, -10], [cd[0] - 140, cd[1] + 135, -50]], 8);
    const rSt = (f) => (f < 0.18 ? lerp(26, 62, f / 0.18) : f < 0.6 ? lerp(62, 50, (f - 0.18) / 0.42) : f < 0.88 ? lerp(50, 26, (f - 0.6) / 0.28) : lerp(20, 14, (f - 0.88) / 0.12));
    this.tubeCloud(stPath, 9 * D, rSt, (f, u, ang) => 0.1 + 0.16 * Math.pow(0.5 + 0.5 * Math.sin(ang * 7 + f * 26), 6), add, rand, false, below);
    /* kidneys with the adrenal glands on top and the ureters */
    for (const side of [-1, 1]) {
      const K = org(side < 0 ? 'kidneyR' : 'kidneyL');
      setG(() => K.off, K.dl);
      const kc = [l1.x - 12, l1.y + (side < 0 ? 45 : 20), side * 128];
      for (let i = 0; i < 1800 * D; i++) {
        const [ux, uy, uz] = randDir();
        if (uz * side < -0.6 && Math.abs(uy) < 0.32 && rand() < 0.85) continue; // the hilum notch
        add(kc[0] + ux * 36, kc[1] + uy * 84, kc[2] + uz * 44, 0.13 + rand() * 0.06 + (Math.abs(uy) > 0.9 ? 0.1 : 0));
      }
      for (let i = 0; i < 400 * D; i++) { const [ux, uy, uz] = randDir(); add(kc[0] + ux * 26, kc[1] - 98 + uy * 14, side * 112 + uz * 20, 0.2); }
      this.tubeCloud(spline3([[kc[0] - 10, kc[1] + 10, side * 86], [kc[0] - 30, kc[1] + 120, side * 70], [kc[0] - 50, kc[1] + 250, side * 58]], 6), 0.8 * D, () => 3, (f) => 0.22 * (1 - f * 0.7), add, rand);
    }
    /* intestines: the large intestine framing the coils of the small intestine */
    const IN = org('intestines'), gb = this.gutBase;
    setG(() => IN.off, IN.dl);
    const P = (dx, dy, z) => [gb[0] + dx, gb[1] + dy, z];
    const colon = spline3([P(50, 150, -150), P(30, 20, -165), P(10, -70, -160), P(-10, -60, -120), P(-40, -40, -50), P(-45, -35, 50), P(20, -110, 160), P(50, 20, 175), P(50, 130, 165), P(10, 190, 110), P(20, 215, 30), P(130, 225, 0), P(220, 215, 0)], 8);
    this.tubeCloud(colon, 4 * D, (f) => (f > 0.85 ? 19 : 24), (f, u, ang, d) => 0.09 + 0.22 * Math.pow(0.5 + 0.5 * Math.cos(d * 0.22), 8), add, rand);
    const sc = P(-10, 40, -5);
    let p = sc.slice(), dir = norm3([1, 0.2, 0.4]);
    const gut = [p];
    for (let i = 0; i < 300; i++) {
      dir = norm3(add3(dir, mul3(randDir(), 0.55)));
      const e = ((p[0] - sc[0]) / 70) ** 2 + ((p[1] - sc[1]) / 90) ** 2 + ((p[2] - sc[2]) / 115) ** 2;
      if (e > 0.7) dir = norm3(add3(dir, mul3(norm3(sub3(sc, p)), 0.8)));
      p = add3(p, mul3(dir, 9));
      gut.push(p);
    }
    this.tubeCloud(gut, 1.6 * D, () => 10, () => 0.1 + rand() * 0.04, add, rand);
  }
  /* ----- arms: collarbone, shoulder blade, upper arm, forearm, wrist and hand, in a relaxed A-pose ----- */
  buildArms() {
    const V = this.vertebrae, T = (l) => V.find((x) => x.label === l);
    const t1 = T('T1'), t2 = T('T2'), t7 = T('T7');
    const shY = this.spineShift(t2.s)[1], dl0 = this.spineDelay(t2.s) + 0.02;
    const St = this.sternum;
    this.arms = [];
    for (const side of [-1, 1]) {
      const out = norm3([0, 0.35, side * 0.94]); // spread out: down and away from the body
      const head = [t2.x - 95, t1.y + 60, side * 345];
      const d1 = norm3([-0.12, 0.9, side * 0.42]), E = add3(head, mul3(d1, 500));
      const d2 = norm3([-0.3, 0.82, side * 0.5]), W = add3(E, mul3(d2, 410));
      const dh = norm3([-0.25, 0.8, side * 0.55]);
      const thumbW = mul3(norm3([0, -dh[2], dh[1]]), side); // across the palm, towards the thumb
      const elbowW = mul3(norm3([0, -d2[2], d2[1]]), side);
      const bones = [];
      const bone = (name, pts, r, level, extra, dl) => {
        const off = add3([0, shY, 0], add3(mul3(out, level), extra || [0, 0, 0]));
        const b = { name, pts, r, off, dl: dl0 + (dl || 0) };
        bones.push(b);
        return b;
      };
      // collarbone (S-shaped) and shoulder blade (a curved triangle on the back of the ribs)
      const sternal = [St.x(St.top + 6) + 8, St.top + 2, side * 26], acromion = [t1.x - 30, t1.y + 8, side * 335];
      bone('collarbone', spline3([sternal, [lerp(sternal[0], acromion[0], 0.3) - 25, sternal[1] - 18, side * 120], [lerp(sternal[0], acromion[0], 0.7) + 10, acromion[1] - 12, side * 250], acromion], 8), 12, 50);
      const SA = [t2.x + 78, t1.y - 5, side * 95], IA = [t7.x + 92, t7.y + 5, side * 120], LA = [head[0] + 45, head[1] + 10, side * 300];
      const scap = { name: 'shoulder blade', tri: [SA, IA, LA], spine: [lerp3(SA, IA, 0.22), add3(acromion, [25, 8, -side * 10])], off: add3([0, shY, 0], [110, 0, side * 90]), dl: dl0 };
      // upper arm, forearm (radius on the thumb side, ulna on the little-finger side) and wrist
      bone('upper arm (humerus)', [add3(head, mul3(d1, 18)), add3(E, mul3(d1, -22))], (f) => (f < 0.08 ? 30 : f > 0.9 ? 28 : 21), 150);
      const ulna = bone('forearm (ulna)', [add3(add3(E, mul3(elbowW, -20)), [22, -24, 0]), add3(W, mul3(thumbW, -28))], (f) => lerp(16, 10, f), 270, null, 0.02);
      const radius = bone('forearm (radius)', [add3(E, mul3(elbowW, 20)), add3(W, mul3(thumbW, 22))], (f) => lerp(11, 17, f), 270, null, 0.02);
      const carpC = add3(W, mul3(dh, 42));
      const wrist = { name: 'wrist', blobs: [], off: add3([0, shY, 0], mul3(out, 360)), dl: dl0 + 0.04 };
      for (const row of [-1, 1]) for (const k of [-1.5, -0.5, 0.5, 1.5]) wrist.blobs.push(add3(carpC, add3(mul3(thumbW, k * 21), mul3(dh, row * 15))));
      // hand: 5 metacarpals and the finger bones, curling slightly towards the palm
      const F = [ // name, across, spread, metacarpal, phalanges
        ['thumb', 36, 0.8, 65, [49, 35]],
        ['index finger', 22, 0.14, 108, [61, 38, 28]],
        ['middle finger', 5, 0, 105, [66, 42, 30]],
        ['ring finger', -12, -0.12, 99, [62, 39, 28]],
        ['little finger', -27, -0.26, 89, [49, 31, 26]],
      ];
      const fingers = [];
      F.forEach(([name, across, spread, mc, ph], fi) => {
        let dir = norm3(add3(dh, mul3(thumbW, spread)));
        if (fi === 0) dir = norm3(add3(dir, [-0.4, -0.1, 0]));
        let p = add3(carpC, add3(mul3(thumbW, across), mul3(dh, fi === 0 ? 8 : 30)));
        const segs = [];
        const lens = [mc, ...ph];
        lens.forEach((L, k) => {
          const d = norm3(add3(dir, [-0.16 * k, 0, 0]));
          const q = add3(p, mul3(d, L));
          const lvl = 400 + k * 38;
          const b = bone(k === 0 ? (fi === 0 ? 'thumb' : 'palm') : name, [p, q], k === 0 ? 8.5 : lerp(7.5, 5, k / 3), lvl, mul3(d, 25 * k), 0.05 + k * 0.015);
          b.finger = fi; b.k = k;
          segs.push(b);
          p = add3(q, mul3(d, 4));
        });
        fingers.push(segs);
      });
      // spots for notes, hand first: the knuckles, then each finger bone, then wrist, forearm and upper arm
      const mid = (b, f) => { const cum = polyCum(b.pts); return polyAt(b.pts, cum, cum[cum.length - 1] * (f == null ? 0.5 : f)).p; };
      const slots = [];
      const put = (p, b) => slots.push({ p, off: b.off, dl: b.dl, bone: b.name });
      const order = [1, 2, 3, 4, 0];
      for (const fi of order) put(mid(fingers[fi][0], 0.55), fingers[fi][0]);
      for (const fi of order) put(mid(fingers[fi][1]), fingers[fi][1]);
      for (const fi of [1, 2, 3, 4]) put(mid(fingers[fi][2]), fingers[fi][2]);
      for (const fi of order) put(mid(fingers[fi][fingers[fi].length - 1], 0.6), fingers[fi][fingers[fi].length - 1]);
      put(add3(carpC, mul3(thumbW, 17)), wrist); put(add3(carpC, mul3(thumbW, -17)), wrist);
      put(mid(radius, 0.75), radius); put(mid(ulna, 0.45), ulna);
      put(mid(radius, 0.3), radius); put(mid(ulna, 0.8), ulna);
      const hum = bones.find((b) => b.name.startsWith('upper arm'));
      for (const f of [0.78, 0.5, 0.22]) put(mid(hum, f), hum);
      const tip = fingers[2][3].pts[1];
      this.arms.push({ side, head, E, W, dh, thumbW, d1, d2, bones, scap, wrist, slots, out, shY, dl0, tip, label: add3(tip, [0, 60, side * 40]) });
    }
    this.armBottom = Math.max(...this.arms.map((a) => a.tip[1]));
    this.armReach = Math.max(...this.arms.map((a) => Math.max(...a.bones.map((b) => Math.abs(b.pts[b.pts.length - 1][2])))));
  }
  /** Point cloud for both arms. */
  buildArmCloud(add, setG, rand, D) {
    const randDir = () => { const uz = rand() * 2 - 1, ph = rand() * TAU, r = Math.sqrt(1 - uz * uz); return [r * Math.cos(ph), r * Math.sin(ph), uz]; };
    const blob = (c, r, n, b) => { for (let i = 0; i < n; i++) { const [a, bb, cc] = randDir(); add(c[0] + a * r, c[1] + bb * r, c[2] + cc * r, b); } };
    for (const arm of this.arms) {
      for (const b of arm.bones) {
        setG(() => b.off, b.dl);
        const rf = typeof b.r === 'function' ? b.r : () => b.r;
        const dens = b.pts.length > 2 ? 1.8 : 0.5 + rf(0.5) * 0.28;
        this.tubeCloud(b.pts, dens * D, rf, (f, u) => (Math.abs(u) > 0.8 ? 0.62 : 0.24) + (f < 0.06 || f > 0.94 ? 0.25 : 0), add, rand);
        if (b.name.startsWith('upper arm')) { // humeral head and the knobs at the elbow
          blob(arm.head, 44, 1500 * D, 0.24);
          const E = add3(arm.E, mul3(arm.d1, -12));
          blob(add3(E, mul3(arm.thumbW, 32)), 20, 450 * D, 0.3);
          blob(add3(E, mul3(arm.thumbW, -34)), 21, 450 * D, 0.3);
        }
        if (b.name === 'forearm (ulna)') blob(b.pts[0], 17, 400 * D, 0.32); // olecranon
        if (b.finger != null) blob(b.pts[0], b.k === 0 ? 10 : 7.5, 100 * D, 0.45); // knuckle joints
      }
      setG(() => arm.wrist.off, arm.wrist.dl);
      for (const c of arm.wrist.blobs) blob(c, 13, 200 * D, 0.32);
      // shoulder blade: a thin triangle with bright borders, its spine and the socket for the arm
      const S = arm.scap, [P, Q, R] = S.tri;
      setG(() => S.off, S.dl);
      for (let i = 0; i < 2600 * D; i++) {
        let a = rand(), b = rand();
        if (a + b > 1) { a = 1 - a; b = 1 - b; }
        const p = add3(P, add3(mul3(sub3(Q, P), a), mul3(sub3(R, P), b)));
        const c = 1 - a - b, edge = Math.min(a, b, c) < 0.035;
        add(p[0] + 18 * Math.sin(Math.PI * Math.min(1, (a + b) * 1.1)) + (rand() - 0.5) * 3, p[1], p[2], edge ? 0.5 : 0.1);
      }
      this.tubeCloud(S.spine, 1.4 * D, () => 6, (f, u) => (Math.abs(u) > 0.7 ? 0.5 : 0.22), add, rand);
      blob(R, 16, 220 * D, 0.3);
    }
  }
  /* ----- pelvis and legs: hip bones, thigh bones, kneecaps, shin bones and feet (standing) ----- */
  buildLegs() {
    const V = this.vertebrae, T = (l) => V.find((x) => x.label === l);
    const l4 = T('L4'), l5 = T('L5'), S = T('S');
    const shS = this.spineShift(S.s)[1], dl0 = this.spineDelay(S.s) + 0.02;
    this.legs = [];
    for (const side of [-1, 1]) {
      const A = [l5.x - 135, S.y + 85, side * 180]; // hip socket
      const K = [A[0] - 20, A[1] + 640, side * 115]; // knee: thighs angle in towards the knees
      const Ank = [K[0] + 5, K[1] + 540, side * 125];
      const floor = Ank[1] + 95;
      const parts = [];
      const part = (name, off, dl) => { const p = { name, off, dl: dl0 + dl, tubes: [], blobs: [] }; parts.push(p); return p; };
      const tube = (p, pts, r, b) => p.tubes.push({ pts, r, b: b || 0.55 });
      const blob = (p, c, r, n, b) => p.blobs.push({ c, r: Array.isArray(r) ? r : [r, r, r], n, b: b || 0.28 });
      // hip bone: a wide curved wing (ilium), the socket, and the pubic and ischial loops meeting at the front
      const hip = part('hip bone', [0, shS, side * 80], 0);
      hip.wing = [[S.x + 15, l4.y - 10, side * 100], [A[0] - 120, l5.y + 20, side * 300], [S.x - 10, S.y + 45, side * 90], [A[0] + 5, A[1] - 50, side * 205]];
      hip.socket = A;
      tube(hip, [[A[0] - 40, A[1] + 25, side * 160], [A[0] - 120, A[1] + 45, side * 16]], 15);
      tube(hip, spline3([[A[0] + 25, A[1] + 40, side * 180], [A[0] + 55, A[1] + 130, side * 135], [A[0] - 25, A[1] + 140, side * 75], [A[0] - 115, A[1] + 85, side * 18]], 8), 14);
      blob(hip, [A[0] - 122, A[1] + 65, side * 10], [14, 30, 8], 260, 0.35);
      // thigh bone: big head in the socket, neck, trochanters, a thick bowed shaft and two wide knobs at the knee
      const fem = part('thigh bone (femur)', [0, shS + 110, side * 150], 0.03);
      blob(fem, A, 40, 1400, 0.26);
      tube(fem, [A, [A[0] + 8, A[1] + 40, side * 235]], 22);
      blob(fem, [A[0] + 20, A[1] + 15, side * 255], [26, 38, 24], 600);
      blob(fem, [A[0] + 22, A[1] + 100, side * 195], 15, 200);
      tube(fem, spline3([[A[0] + 8, A[1] + 60, side * 228], [A[0] - 22, A[1] + 340, side * 175], [K[0], K[1] - 45, side * 122]], 8), (f) => (f > 0.85 ? lerp(26, 36, (f - 0.85) / 0.15) : 26));
      for (const dz of [-34, 34]) blob(fem, [K[0] + 8, K[1] - 12, K[2] + dz], [32, 30, 28], 700);
      const pat = part('kneecap', [-130, shS + 170, side * 165], 0.05);
      blob(pat, [K[0] - 55, K[1] - 15, K[2]], [12, 34, 30], 500, 0.42);
      // shin: a thick tibia with a wide top and a thinner fibula on the outside
      const tib = part('shin bone (tibia)', [0, shS + 240, side * 185], 0.06);
      blob(tib, [K[0], K[1] + 36, K[2]], [38, 14, 52], 800, 0.3);
      blob(tib, [K[0] - 30, K[1] + 80, K[2]], 13, 150);
      tube(tib, spline3([[K[0], K[1] + 42, K[2]], [K[0] - 12, K[1] + 280, K[2] - side * 2], [Ank[0] - 4, Ank[1] - 28, Ank[2] - side * 8]], 6), (f) => (f < 0.1 ? lerp(32, 24, f / 0.1) : f > 0.9 ? lerp(19, 26, (f - 0.9) / 0.1) : lerp(24, 19, f)));
      blob(tib, [Ank[0], Ank[1] + 6, Ank[2] - side * 32], 14, 180);
      tube(tib, [[K[0] + 22, K[1] + 62, K[2] + side * 58], [Ank[0] + 16, Ank[1] + 6, Ank[2] + side * 50]], 10);
      blob(tib, [K[0] + 22, K[1] + 58, K[2] + side * 58], 15, 180);
      blob(tib, [Ank[0] + 16, Ank[1] + 10, Ank[2] + side * 50], 15, 180);
      // foot: ankle bone, a big heel, midfoot, 5 metatarsals and the toes
      const ft = part('foot', [-40, shS + 340, side * 205], 0.08);
      blob(ft, [Ank[0], Ank[1] + 40, Ank[2]], [36, 22, 28], 600);
      blob(ft, [Ank[0] + 62, Ank[1] + 78, Ank[2]], [60, 30, 28], 900);
      for (const dz of [-24, 0, 24]) blob(ft, [Ank[0] - 62, Ank[1] + 58, Ank[2] - side * dz], [20, 16, 13], 160);
      blob(ft, [Ank[0] - 48, Ank[1] + 74, Ank[2] + side * 38], [22, 16, 15], 180);
      for (let i = 0; i < 5; i++) {
        const base = [Ank[0] - 88, Ank[1] + 68 + i * 4, Ank[2] + side * (-32 + i * 17)];
        const end = [Ank[0] - 265 + i * 18, floor - 16, Ank[2] + side * (-40 + i * 22)];
        tube(ft, [base, end], i === 0 ? 12 : 8);
        let p = add3(end, [-6, 0, 0]);
        for (const L of i === 0 ? [52, 40] : [40, 24, 18]) {
          const q = add3(p, [-L, 5, 0]);
          tube(ft, [p, q], i === 0 ? 10 : 6);
          p = add3(q, [-4, 0, 0]);
        }
      }
      this.legs.push({ side, A, K, Ank, floor, parts, shS, dl0 });
    }
    this.legBottom = this.legs[0].floor;
    this.legShift = shS;
  }
  /** Point cloud for the pelvis and both legs. */
  buildLegCloud(add, setG, rand, D) {
    const randDir = () => { const uz = rand() * 2 - 1, ph = rand() * TAU, r = Math.sqrt(1 - uz * uz); return [r * Math.cos(ph), r * Math.sin(ph), uz]; };
    for (const leg of this.legs) {
      const side = leg.side;
      for (const p of leg.parts) {
        setG(() => p.off, p.dl);
        for (const t of p.tubes) {
          const rf = typeof t.r === 'function' ? t.r : () => t.r;
          this.tubeCloud(t.pts, (0.5 + rf(0.5) * 0.28) * D, rf, (f, u) => (Math.abs(u) > 0.8 ? t.b + 0.07 : 0.22) + (f < 0.05 || f > 0.95 ? 0.2 : 0), add, rand);
        }
        for (const b of p.blobs) for (let i = 0; i < b.n * D; i++) { const [x, y, z] = randDir(); add(b.c[0] + x * b.r[0], b.c[1] + y * b.r[1], b.c[2] + z * b.r[2], b.b); }
        if (p.wing) { // the ilium: a bent four-corner sheet with a bright crest
          const [P00, P10, P01, P11] = p.wing;
          for (let i = 0; i < 6500 * D; i++) {
            const u = rand(), v = rand();
            const q = lerp3(lerp3(P00, P10, u), lerp3(P01, P11, u), v);
            const edge = u < 0.04 || u > 0.96 || v < 0.05;
            add(q[0] + (rand() - 0.5) * 6, q[1] - 45 * Math.sin(Math.PI * u) * (1 - v), q[2] + side * 40 * Math.sin(Math.PI * u) * Math.sin(Math.PI * v), v < 0.05 ? 0.6 : edge ? 0.45 : 0.11);
          }
          const A = p.socket; // rim of the hip socket, facing outwards
          for (let i = 0; i < 900 * D; i++) { const a = rand() * TAU, rr = 46 + rand() * 5; add(A[0] + Math.cos(a) * rr, A[1] + Math.sin(a) * rr, A[2] + side * (6 + rand() * 6), 0.45); }
        }
      }
    }
  }
  /** Peripheral nervous system: sympathetic chains, vagus and phrenic nerves, intercostal nerves, plexuses. */
  buildNerveCloud(add, setG, rand, D, ribs, arms, legs) {
    const randDir = () => { const uz = rand() * 2 - 1, ph = rand() * TAU, r = Math.sqrt(1 - uz * uz); return [r * Math.cos(ph), r * Math.sin(ph), uz]; };
    const Tv = (l) => this.vertebrae.find((x) => x.label === l);
    const sp = (s, ant, z) => { const q = this.spineAt(s); return [q.x + q.ax * ant, q.y + q.ay * ant, z]; };
    const sOfY = (y) => clamp(y - this.stemBottom[1], 0, this.spineLength);
    const spineSide = (k) => (x, y, z) => { const sh = this.spineShift(sOfY(y)); return [sh[0], sh[1], sh[2] + z * k]; };
    const spineDl = (x, y) => this.spineDelay(sOfY(y));
    const H = this.heart;
    const nerve = (ctrl, dens, r, b) => this.tubeCloud(spline3(ctrl, 6), dens * D, typeof r === 'function' ? r : () => r, typeof b === 'function' ? b : () => b, add, rand);
    /* sympathetic chains: a beaded cord down each side of the vertebral bodies */
    setG(spineSide(0.3), spineDl);
    for (const side of [-1, 1]) {
      const chainAt = (v, s) => sp(s, 8 + v.bodyW / 2, side * (v.bodyW * 0.62 + 10));
      const chain = [];
      for (let s = 20; s < this.spineLength - 80; s += 24) chain.push(chainAt(this.vertebrae[this.vertebraIndexAt(s)], s));
      this.tubeCloud(chain, 0.7 * D, () => 1.5, () => 0.22, add, rand);
      for (const v of this.vertebrae) {
        if (v.region === 'coccyx') continue;
        const g = chainAt(v, v.s);
        for (let i = 0; i < 30 * D; i++) { const [a, b, c] = randDir(); add(g[0] + a * 4, g[1] + b * 6, g[2] + c * 4, 0.5); }
      }
    }
    /* vagus nerves: from the brainstem down the neck, past the heart and lungs, along the gullet to the stomach */
    setG(spineSide(0.2), spineDl);
    const st = this.stemBottom, cd = this.cardia, t5 = Tv('T5'), t10 = Tv('T10');
    for (const side of [-1, 1]) {
      nerve([[st[0] - 25, st[1] - 30, side * 18], sp(60, 66, side * 40), sp(180, 70, side * 40), sp(Tv('T2').s, 92, side * 34), sp(t5.s, 70, side * 48), sp(Tv('T8').s, 52, side * 16), sp(t10.s, 50, 24 + side * 10), [cd[0] + 6, cd[1] - 10, cd[2] + side * 12]], 1.1, 2, 0.36);
      if (H) nerve([sp(Tv('T3').s, 85, side * 34), lerp3(sp(Tv('T3').s, 85, side * 34), H.B, 0.5), H.B], 0.6, 1.2, 0.22); // to the heart
    }
    /* phrenic nerves: from the neck down beside the heart to the diaphragm */
    if (H) for (const side of [-1, 1]) {
      nerve([sp(130, 45, side * 55), sp(230, 70, side * 72), [H.C[0] + 40, H.C[1] - 150, side * 120], [H.C[0] + 10, H.C[1] - 20, H.C[2] + side * 145], [H.C[0] - 10, this.lungBaseY(H.C[0], side * 150) + 10, side * 150]], 0.9, 1.6, 0.28);
    }
    /* intercostal nerves: under each rib */
    if (ribs && this.ribs) for (const rib of this.ribs) {
      if (rib.k > 11) continue;
      setG((x, y, z) => rib.off([x, y, z]), rib.dl);
      this.tubeCloud(rib.bone.slice(1).map((p) => [p[0], p[1] + 11, p[2] * 0.97]), 0.28 * D, () => 1.2, (f) => 0.2 * (1 - f * 0.5), add, rand);
    }
    /* brachial plexus out towards the arms, and the femoral and sciatic nerves towards the legs (they fade out) */
    setG(spineSide(0.3), spineDl);
    const c7 = Tv('C7'), l4 = Tv('L4'), S = Tv('S');
    for (const side of [-1, 1]) {
      const trunk = [c7.x - 30, c7.y + 30, side * 160];
      for (const lab of ['C5', 'C6', 'C7', 'T1']) {
        const v = Tv(lab);
        nerve([[v.x + 5, v.y + 10, side * 60], [lerp(v.x, trunk[0], 0.5), lerp(v.y, trunk[1], 0.5), side * 110], trunk], 0.8, 2, 0.3);
      }
      const arm = arms && this.arms && this.arms.find((a) => a.side === side);
      if (arm) { // median, ulnar and radial nerves run down the arm into the hand
        setG((x, y) => add3([0, arm.shY, 0], mul3(arm.out, 400 * clamp((y - arm.head[1]) / (arm.tip[1] - arm.head[1]), 0, 1))), arm.dl0);
        const ax = add3(arm.head, [-20, 70, -side * 30]);
        for (const [k, sh] of [[0, 0], [1, -1], [-1, 1]]) {
          const along = (P, d, w) => add3(P, add3(mul3(w, sh * 16), [-12 - k * 4, 0, 0]));
          nerve([trunk, ax, along(lerp3(arm.head, arm.E, 0.5), arm.d1, arm.thumbW), along(arm.E, arm.d2, arm.thumbW), along(lerp3(arm.E, arm.W, 0.5), arm.d2, arm.thumbW), along(arm.W, arm.dh, arm.thumbW), add3(arm.W, add3(mul3(arm.dh, 90), mul3(arm.thumbW, sh * 22)))], 1.1, (f) => 2.6 * (1 - f * 0.5), (f) => 0.3 * (1 - f * 0.6));
        }
        setG(spineSide(0.3), spineDl);
      } else nerve([trunk, [trunk[0] + 10, trunk[1] + 60, side * 250], [trunk[0] + 20, trunk[1] + 160, side * 320], [trunk[0] + 25, trunk[1] + 300, side * 350]], 1.2, (f) => 3 * (1 - f * 0.5), (f) => 0.34 * (1 - f));
      const J = [l4.x - 50, l4.y + 90, side * 95];
      for (const lab of ['L2', 'L3', 'L4']) { const v = Tv(lab); nerve([[v.x + 5, v.y + 15, side * 55], J], 0.8, 2, 0.28); }
      const leg = legs && this.legs && this.legs.find((l) => l.side === side);
      if (leg) setG((x, y, z) => { if (y < leg.A[1]) return spineSide(0.3)(x, y, z); const t = clamp((y - leg.A[1]) / (leg.floor - leg.A[1]), 0, 1); return [0, leg.shS + 290 * t, side * (70 + 110 * t)]; }, (x, y) => (y < leg.A[1] ? spineDl(x, y) : leg.dl0));
      if (leg) nerve([J, [leg.A[0] - 45, leg.A[1] + 10, side * 150], [leg.A[0] - 55, leg.A[1] + 200, side * 160], [leg.A[0] - 50, leg.A[1] + 330, side * 150]], 1.1, 2.5, (f) => 0.3 * (1 - f)); // femoral
      else nerve([J, [J[0] - 60, J[1] + 110, side * 118], [J[0] - 70, J[1] + 220, side * 125]], 1.1, 2.5, (f) => 0.3 * (1 - f));
      const J2 = [S.x + 10, S.y + 10, side * 85];
      for (const lab of ['L4', 'L5']) { const v = Tv(lab); nerve([[v.x + 5, v.y + 15, side * 55], J2], 0.8, 2.4, 0.3); }
      if (leg) { // sciatic nerve down the back of the thigh, then the tibial nerve to the sole
        const { A, K, Ank, floor } = leg;
        nerve([J2, [A[0] + 60, A[1] + 40, side * 140], [K[0] + 40, K[1] - 250, side * 135], [K[0] + 35, K[1], side * 120], [Ank[0] + 25, Ank[1] - 20, side * 120], [Ank[0] - 120, floor - 15, side * 120]], 1.2, (f) => 3.5 * (1 - f * 0.6), (f) => 0.36 * (1 - f * 0.7));
        setG(spineSide(0.3), spineDl);
      } else nerve([J2, [S.x + 20, S.y + 110, side * 110], [S.x + 10, S.y + 220, side * 120]], 1.4, 3.5, (f) => 0.36 * (1 - f));
    }
  }
  heartR(t) { return 116 * Math.pow(Math.max(0, Math.sin(Math.PI * (0.16 + 0.84 * t))), 0.75) * (1 - 0.2 * t); }
  /**
   * The heart cloud: ventricles with muscle fibres and coronary arteries, atria and auricles, the
   * aorta (arch, descending along the spine, iliac split), arch branches, carotids up to the circle
   * of Willis, pulmonary trunk and arteries, pulmonary veins, and both venae cavae.
   * ch: 0 = heart colour, 1 = vein colour. amp: >0 ventricle beat, <0 atrial beat, 0 none.
   * pd: distance along the arteries from the heart (for the pulse wave), -1 = no pulse.
   */
  buildHeartCloud(detail) {
    const D = clamp(detail, 0.25, 3);
    const H = this.heart;
    const rand = mulberry(4242);
    const P = [], Bv = [], CH = [], O = [], DL = [], AM = [], PD = [];
    let gOff = () => H.off, gDl = 0.3;
    const add = (p, b, ch, amp, pd) => {
      P.push(p[0], p[1], p[2]); Bv.push(b); CH.push(ch); AM.push(amp); PD.push(pd);
      const o = gOff(p); O.push(o[0], o[1], o[2]);
      DL.push(typeof gDl === 'function' ? gDl(p) : gDl);
    };
    const randDir = () => {
      const uz = rand() * 2 - 1, ph = rand() * TAU, r = Math.sqrt(1 - uz * uz);
      return [r * Math.cos(ph), r * Math.sin(ph), uz];
    };
    const { B: base, u, v, w, Lh } = H;
    const at = (t, th, rr) => add3(add3(base, mul3(u, t * Lh)), add3(mul3(v, Math.cos(th) * rr), mul3(w, Math.sin(th) * rr * 0.85)));
    const angD = (a, b) => { const d = (((a - b) % TAU) + TAU) % TAU; return d > Math.PI ? TAU - d : d; };
    const LAD = Math.PI + 0.25, PDA = 0.15;
    /* ventricles */
    const nBody = Math.round(13000 * D);
    for (let made = 0, g = 0; made < nBody && g < nBody * 5; g++) {
      const t = rand(), R = this.heartR(t);
      if (rand() > R / 118) continue;
      const th = rand() * TAU;
      const fiber = 0.5 + 0.5 * Math.sin(th * 7 + t * 16 + Math.sin(th * 3) * 0.8);
      let b = 0.3 * (0.6 + 0.8 * fiber * fiber);
      let dv = Math.min(angD(th, LAD) * R, angD(th, PDA) * R, Math.abs(t - 0.07) * Lh);
      for (const t0 of [0.28, 0.48, 0.68]) if (t > t0 && t < t0 + 0.22) dv = Math.min(dv, angD(th, LAD + (t - t0) * 2.4) * R);
      for (const t0 of [0.3, 0.55]) if (t > t0 && t < t0 + 0.2) dv = Math.min(dv, angD(th, PDA - (t - t0) * 2.2) * R);
      let rr = R;
      if (dv < 3.5) { b = 1.05; rr = R + 2.5; } else if (dv < 9) { b *= 0.4; rr = R - 2; }
      add(at(t, th, rr), b, 0, 1, -1);
      made++;
    }
    for (let i = 0; i < 900 * D; i++) { const t = 0.05 + rand() * 0.9; add(at(t, rand() * TAU, this.heartR(t) * Math.sqrt(rand()) * 0.9), 0.06, 0, 1, -1); }
    for (let i = 0; i < 900 * D; i++) { const t = 0.08 + rand() * 0.85; add(at(t, LAD, this.heartR(t) * (rand() * 2 - 1) * 0.92), 0.13, 0, 1, -1); } // septum
    /* atria and auricles */
    const inBody = (p) => {
      const d = sub3(p, base), t = dot3(d, u) / Lh;
      if (t < 0 || t > 1) return false;
      return len3(sub3(d, mul3(u, t * Lh))) < this.heartR(t) * 0.92;
    };
    const blob = (c, rx, ry, rz, n, b) => {
      for (let i = 0; i < n; i++) {
        const [dx, dy, dz] = randDir();
        const p = add3(c, add3(add3(mul3(u, dx * rx), mul3(v, dy * ry)), mul3(w, dz * rz)));
        if (inBody(p)) continue;
        add(p, b * (0.8 + 0.4 * rand()), 0, -1, -1);
      }
    };
    const RA = add3(base, add3(mul3(w, 68), add3(mul3(u, -18), mul3(v, -8))));
    const LA = add3(base, add3(mul3(v, 60), add3(mul3(w, -21), mul3(u, -26))));
    blob(RA, 52, 50, 47, 3200 * D, 0.26);
    blob(LA, 44, 52, 50, 2600 * D, 0.24);
    blob(add3(base, add3(mul3(w, 57), add3(mul3(v, -57), mul3(u, -8)))), 21, 21, 21, 420 * D, 0.42);
    blob(add3(base, add3(mul3(w, -60), mul3(v, -39))), 18, 18, 18, 360 * D, 0.42);
    /* vessels */
    const tube = (ctrl, rFn, n, bFn, ch, pd0, beatNear) => {
      const pts = spline3(ctrl, 8);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + len3(sub3(pts[i], pts[i - 1])));
      const L = cum[cum.length - 1] || 1;
      for (let k = 0; k < n; k++) {
        const d = rand() * L;
        let i = 1;
        while (i < pts.length - 1 && cum[i] < d) i++;
        const a = pts[i - 1], b2 = pts[i], f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
        const c = lerp3(a, b2, f), T = norm3(sub3(b2, a));
        const ref = Math.abs(T[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
        const n1 = norm3(cross3(T, ref)), n2 = cross3(T, n1);
        const ph = rand() * TAU, r = rFn(d / L);
        const p = add3(c, add3(mul3(n1, Math.cos(ph) * r), mul3(n2, Math.sin(ph) * r)));
        const fl = d / L;
        add(p, bFn(fl) * (0.75 + 0.5 * rand()), ch, beatNear && fl < 0.12 ? 0.4 : 0, pd0 < 0 ? -1 : pd0 + d);
      }
      return L;
    };
    const sp = (s, ant, z) => { const q = this.spineAt(s); return [q.x + q.ax * ant, q.y + q.ay * ant, z]; };
    const sOfY = (y) => y - this.stemBottom[1];
    const alongSpine = (yLimit) => (p) => (p[1] < yLimit ? H.off : this.spineShift(sOfY(p[1])));
    const alongSpineDl = (yLimit) => (p) => (p[1] < yLimit ? 0.3 : this.spineDelay(sOfY(p[1])));
    const T4 = this.vertebrae.find((x) => x.label === 'T4') || this.vertebrae[10];
    const L4 = this.vertebrae.find((x) => x.label === 'L4') || this.vertebrae[22];
    const L2 = this.vertebrae.find((x) => x.label === 'L2') || this.vertebrae[20];
    // aorta: root, ascending, arch, then down the front-left of the vertebral bodies
    const a0 = add3(base, add3(mul3(u, 28), mul3(v, -6)));
    const a1 = add3(base, [-10, -75, -2]);
    const d0 = sp(T4.s, 46, 32);
    const a2 = [lerp(a1[0], d0[0], 0.45), a1[1] - 48, 8];
    const a3 = [lerp(a1[0], d0[0], 0.9) + 4, a1[1] - 30, 22];
    gOff = () => H.off; gDl = 0.3;
    const archL = tube([a0, a1, a2, a3, d0], (f) => lerp(20, 15, f), Math.round(900 * D), () => 0.5, 0, 0, true);
    const descCtrl = [d0];
    for (let s = T4.s + 60; s < L4.s; s += 70) descCtrl.push(sp(s, 46, lerp(32, 8, (s - T4.s) / (L4.s - T4.s))));
    const aEnd = sp(L4.s + 10, 42, 6);
    descCtrl.push(aEnd);
    gOff = (p) => this.spineShift(sOfY(p[1])); gDl = (p) => this.spineDelay(sOfY(p[1]));
    const aortaL = archL + tube(descCtrl, (f) => lerp(14, 10, f), Math.round(1700 * D), () => 0.5, 0, archL, false);
    for (const side of [-1, 1]) {
      tube([aEnd, add3(aEnd, [-10, 50, side * 40]), add3(aEnd, [-30, 130, side * 70])], () => 8, Math.round(300 * D), (f) => 0.5 * (1 - f * 0.6), 0, aortaL, false);
    }
    // arch branches: brachiocephalic (right subclavian + right carotid), left carotid, left subclavian
    const o1 = lerp3(a1, a2, 0.6), o2 = a2, o3 = lerp3(a2, a3, 0.7);
    const bc = add3(o1, [-4, -45, -22]);
    gOff = () => H.off; gDl = 0.3;
    tube([o1, bc], () => 10, Math.round(220 * D), () => 0.5, 0, 110, false);
    tube([bc, add3(bc, [0, -10, -60]), add3(bc, [10, 15, -130])], () => 7, Math.round(280 * D), (f) => 0.5 * (1 - f * 0.8), 0, 160, false);
    tube([o3, add3(o3, [0, -25, 40]), add3(o3, [8, -5, 110]), add3(o3, [15, 20, 160])], () => 7, Math.round(300 * D), (f) => 0.5 * (1 - f * 0.8), 0, 170, false);
    // carotids up the front of the neck to the base of the brain
    const top = 140;
    for (const [origin, z, pd0] of [[bc, -30, 160], [o2, 30, 140]]) {
      const oy = origin[1];
      gOff = (p) => lerp3(H.off, this.exStem, clamp((oy - p[1]) / (oy - top), 0, 1));
      gDl = (p) => lerp(0.3, 0.15, clamp((oy - p[1]) / (oy - top), 0, 1));
      tube([origin, sp(250, 72, z), sp(150, 72, z), sp(60, 72, z), [104, 140, z * 0.87], [96, 118, z * 0.73]], () => 6, Math.round(650 * D), () => 0.5, 0, pd0, false);
    }
    // circle of Willis and middle cerebral arteries
    gOff = () => this.exStem; gDl = 0.15;
    const ring = [];
    for (let k = 0; k <= 10; k++) { const a = (k / 10) * TAU; ring.push([92 + Math.cos(a) * 24, 112, Math.sin(a) * 24]); }
    tube(ring, () => 3, Math.round(320 * D), () => 0.8, 0, 600, false);
    for (const side of [-1, 1]) tube([[92, 112, side * 24], [70, 60, side * 90], [40, 20, side * 170], [10, -10, side * 230]], () => 3, Math.round(260 * D), (f) => 0.6 * (1 - f * 0.7), 0, 640, false);
    // pulmonary trunk and arteries (vein colour: they carry blood without oxygen)
    gOff = () => H.off; gDl = 0.3;
    const pt0 = add3(base, add3(mul3(v, -50), add3(mul3(w, -16), mul3(u, 24))));
    const pt1 = add3(pt0, [24, -95, 18]);
    tube([pt0, add3(pt0, [-8, -60, 10]), pt1], () => 16, Math.round(520 * D), () => 0.5, 1, 0, true);
    tube([pt1, add3(pt1, [30, -4, 50]), add3(pt1, [60, 6, 110])], () => 9, Math.round(320 * D), (f) => 0.5 * (1 - f * 0.5), 1, 90, false);
    tube([pt1, add3(pt1, [28, 6, -40]), add3(pt1, [55, 12, -120])], () => 9, Math.round(320 * D), (f) => 0.5 * (1 - f * 0.5), 1, 90, false);
    // pulmonary veins into the left atrium (heart colour: they carry blood with oxygen)
    for (const side of [-1, 1]) tube([add3(LA, [10, -10, side * 40]), add3(LA, [30, -15, side * 110])], () => 6, Math.round(140 * D), () => 0.4, 0, -1, false);
    // superior and inferior vena cava (vein colour)
    tube([add3(RA, mul3(u, -40)), add3(RA, [5, -160, 5]), add3(RA, [8, -220, 2])], () => 14, Math.round(520 * D), (f) => 0.5 * (1 - f * 0.4), 1, -1, false);
    const ivcTop = add3(RA, mul3(u, 40));
    gOff = alongSpine(ivcTop[1] + 40); gDl = alongSpineDl(ivcTop[1] + 40);
    const ivc = [ivcTop];
    for (let s = H.s + 90; s < L2.s; s += 80) ivc.push(sp(s, 40, -30));
    ivc.push(sp(L2.s + 40, 40, -26));
    tube(ivc, () => 12, Math.round(1300 * D), () => 0.42, 1, -1, false);
    H.archTop = a2;
    H.carotidTop = [100, 130, 0];
    return {
      pos: new Float32Array(P), b: new Float32Array(Bv), ch: new Uint8Array(CH), off: new Float32Array(O),
      dl: new Float32Array(DL), amp: new Float32Array(AM), pd: new Float32Array(PD), n: Bv.length,
    };
  }
  radiusTable(poly) {
    const n = 720, t = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const th = (i / n) * TAU;
      t[i] = rayDist(this.C[0], this.C[1], Math.cos(th), Math.sin(th), poly);
    }
    return t;
  }
  rAt(tab, th) {
    const n = tab.length;
    let f = ((th % TAU) + TAU) % TAU / TAU * n;
    const i = Math.floor(f) % n, j = (i + 1) % n;
    f -= Math.floor(f);
    return lerp(tab[i], tab[j], f);
  }
  /** Map a unit direction (ux,uy,uz) and fraction rho to a point inside the given shape. */
  shapePoint(tab, ux, uy, uz, rho) {
    const R = this.rAt(tab, Math.atan2(uy, ux));
    return [this.C[0] + ux * R * rho, this.C[1] + uy * R * rho, uz * this.W * rho];
  }
  /** Normalised radius of a point relative to the shape (1 = on the surface). */
  shapeRho(tab, x, y, z) {
    const dx = x - this.C[0], dy = y - this.C[1];
    const R = this.rAt(tab, Math.atan2(dy, dx)) || 1;
    return Math.hypot(dx / R, dy / R, z / this.W);
  }

  buildSpine() {
    const segs = [];
    for (let i = 1; i <= 7; i++) segs.push({ label: 'C' + i, region: 'cervical', len: 36 });
    for (let i = 1; i <= 12; i++) segs.push({ label: 'T' + i, region: 'thoracic', len: 46 });
    for (let i = 1; i <= 5; i++) segs.push({ label: 'L' + i, region: 'lumbar', len: 56 });
    segs.push({ label: 'S', region: 'sacral', len: 118 });
    segs.push({ label: 'Co', region: 'coccyx', len: 40 });
    const L = segs.reduce((a, s) => a + s.len, 0);
    const start = this.stemBottom;
    const ctrl = [[0, 0], [0.1, -16], [0.24, -6], [0.44, 26], [0.6, 12], [0.76, -20], [0.88, -4], [1, 36]];
    const dxAt = (u) => {
      let i = 0;
      while (i < ctrl.length - 2 && ctrl[i + 1][0] < u) i++;
      const a = ctrl[Math.max(0, i - 1)], b = ctrl[i], c = ctrl[i + 1], d = ctrl[Math.min(ctrl.length - 1, i + 2)];
      const t = clamp((u - b[0]) / (c[0] - b[0]), 0, 1);
      return crPt([0, a[1]], [0, b[1]], [0, c[1]], [0, d[1]], t)[1];
    };
    this.spineLength = L;
    this.spineAt = (s) => {
      const u = clamp(s / L, 0, 1);
      const x = start[0] + dxAt(u), y = start[1] + s;
      const e = 2;
      const dx = dxAt(clamp((s + e) / L, 0, 1)) - dxAt(clamp((s - e) / L, 0, 1));
      const tl = Math.hypot(dx, 2 * e);
      const tx = dx / tl, ty = (2 * e) / tl;
      // anterior (towards the face) is (-ty, tx)
      return { x, y, tx, ty, ax: -ty, ay: tx };
    };
    const dims = {
      cervical: { bodyW: 30, sp: 26, tp: 30, canal: 13 }, thoracic: { bodyW: 40, sp: 42, tp: 46, canal: 11 },
      lumbar: { bodyW: 54, sp: 36, tp: 52, canal: 12 }, sacral: { bodyW: 62, sp: 30, tp: 70, canal: 10 }, coccyx: { bodyW: 22, sp: 0, tp: 0, canal: 4 },
    };
    let s = 0;
    this.vertebrae = segs.map((g, i) => {
      const mid = s + g.len / 2;
      const q = this.spineAt(mid);
      const v = Object.assign({ index: i, label: g.label, region: g.region, len: g.len, s0: s, s1: s + g.len, s: mid, x: q.x, y: q.y, q }, dims[g.region]);
      s += g.len;
      return v;
    });
    const l2 = this.vertebrae.find((v) => v.label === 'L2');
    this.conusS = l2 ? l2.s0 : L * 0.7;
    const tip = this.spineAt(L);
    this.spineTip = [tip.x, tip.y, 0];
  }
  nerveSlot(i, side, j) {
    const v = this.vertebrae[i];
    const q = v.q;
    const out = 64 + j * 30;
    const drop = 18 + j * 9;
    return [v.x + q.tx * drop - q.ax * 6, v.y + q.ty * drop - q.ay * 6, side * out];
  }
  cordRoute(sTarget) {
    const pts = [];
    for (let s = this.spineLength; s >= sTarget; s -= 40) { const q = this.spineAt(s); pts.push([q.x, q.y, 0]); }
    const q = this.spineAt(Math.max(0, sTarget)); pts.push([q.x, q.y, 0]);
    return pts;
  }
  lobeAt(x, y, z) {
    if (Math.hypot(x - this.C[0], y - this.C[1], z) < 60) return 'core';
    const cc = this.cerebellumC, cr = this.cerebellumR;
    if (((x - cc[0]) / cr[0]) ** 2 + ((y - cc[1]) / cr[1]) ** 2 + ((z || 0) / cr[2]) ** 2 < 1.15 || (y > 130 && x > 210)) return 'cerebellum';
    const lineY = (line, px) => {
      if (px <= line[0][0]) return line[0][1];
      for (let i = 1; i < line.length; i++) if (px <= line[i][0]) { const a = line[i - 1], b = line[i]; return lerp(a[1], b[1], (px - a[0]) / (b[0] - a[0] || 1)); }
      return line[line.length - 1][1];
    };
    if (x > 330 || (x > 250 && y > -60)) return 'occipital';
    if (x > -230 && x < 260 && y > lineY(this.lines.lateral, x)) return 'temporal';
    const c = this.lines.central;
    let cx = c[c.length - 1][0];
    for (let i = 1; i < c.length; i++) if (y <= c[i][1]) { const a = c[i - 1], b = c[i]; cx = lerp(a[0], b[0], (y - a[1]) / (b[1] - a[1] || 1)); break; }
    return x < cx ? 'frontal' : 'parietal';
  }

  /**
   * Build the hologram point cloud. Returns { pos: Float32Array(x,y,z...), b: Float32Array, n }.
   * b is brightness (0..1+). detail scales the point counts.
   */
  buildCloud(detail, opts) {
    const o = opts || {};
    const D = clamp(detail, 0.25, 3);
    const rand = mulberry(90210);
    const noise = makeNoise(77);
    const noise2 = makeNoise(1234);
    const P = [], B = [], O = [], DLs = [];
    const jr = mulberry(31337);
    const ZERO = [0, 0, 0];
    let gOff = null, gDl = 0;
    const setG = (fn, dl) => { gOff = fn; gDl = dl; };
    const add = (x, y, z, b) => {
      P.push(x, y, z); B.push(b);
      const o = gOff ? gOff(x, y, z) : ZERO;
      O.push(o[0], o[1], o[2]);
      DLs.push(typeof gDl === 'function' ? gDl(x, y, z) : gDl + jr() * 0.04);
    };
    const C = this.C, W = this.W;
    const sideOf = (z) => (z < 0 ? -1 : 1);
    const fissureLines = Object.values(this.lines);
    const majors = [this.lines.lateral, this.lines.central, this.lines.parietoOccipital];
    const randDir = () => {
      const uz = rand() * 2 - 1, ph = rand() * TAU, r = Math.sqrt(1 - uz * uz);
      return [r * Math.cos(ph), r * Math.sin(ph), uz];
    };
    let Rmax = 0;
    for (const r of this.rC) Rmax = Math.max(Rmax, r);

    /* --- cerebrum surface: gyri from ridged noise, dark sulci, deep fissures, split hemispheres --- */
    setG((x, y, z) => this.lobeOffset(this.lobeAt(x, y, z), sideOf(z)), 0.02);
    const nSurf = Math.round(50000 * D);
    let made = 0, guard = 0;
    while (made < nSurf && guard++ < nSurf * 20) {
      let [ux, uy, uz] = randDir();
      const R = this.rAt(this.rC, Math.atan2(uy, ux));
      if (rand() > (R / Rmax) * 0.85 + 0.15) continue; // even out density
      let rho = 1;
      // longitudinal fissure between the hemispheres (top and front/back, not underneath)
      const az = Math.abs(uz);
      if (az < 0.16 && uy < 0.35) rho *= 1 - 0.22 * Math.pow(1 - az / 0.16, 2);
      let [x, y, z] = this.shapePoint(this.rC, ux, uy, uz, rho);
      z += Math.sign(uz || 1) * 7;
      // gyri: ridged noise, two octaves
      const f = 1 / 40;
      const n1 = noise(x * f, y * f, z * f), n2 = noise2(x * f * 2.1, y * f * 2.1, z * f * 2.1);
      const ridge = 1 - Math.abs(n1 * 2 - 1);
      const ridge2 = 1 - Math.abs(n2 * 2 - 1);
      const g = clamp(ridge * 0.78 + ridge2 * 0.22, 0, 1);
      // put most points on the crests of the folds so the gyri read as bright ridges
      if (rand() > 0.08 + 0.92 * Math.pow(g, 6)) continue;
      const bump = 1 + 0.035 * (g - 0.55);
      x = C[0] + (x - C[0]) * bump; y = C[1] + (y - C[1]) * bump; z = z * bump;
      let b = 0.22 + 0.78 * Math.pow(g, 3);
      // fissures and named sulci on the lateral surfaces
      if (az > 0.28) {
        let dmin = Infinity;
        for (const line of majors) dmin = Math.min(dmin, distToPolyline(x, y, line));
        if (dmin < 11) { b *= 0.12 + 0.6 * (dmin / 11); x = C[0] + (x - C[0]) * 0.975; y = C[1] + (y - C[1]) * 0.975; }
        else {
          let dm2 = Infinity;
          for (const line of fissureLines) dm2 = Math.min(dm2, distToPolyline(x, y, line));
          if (dm2 < 7) b *= 0.35 + 0.65 * (dm2 / 7);
        }
      }
      if (az < 0.05 && uy < 0.35) b *= 0.5;
      add(x, y, z, b);
      made++;
    }
    /* --- medial wall: faint midline surface inside the fissure --- */
    for (let i = 0; i < 2500 * D; i++) {
      const x = -460 + rand() * 920, y = -350 + rand() * 520;
      if (!pointInPoly(x, y, this.cerebrum)) continue;
      const rho = this.shapeRho(this.rC, x, y, 0);
      if (rho > 0.97) continue;
      add(x, y, (rand() < 0.5 ? -1 : 1) * 6, 0.07);
    }
    /* --- corpus callosum: the bright arch joining the hemispheres --- */
    setG(null, 0);
    const cc = splineOpen([[-180, -40], [-150, -110], [-60, -150], [60, -150], [160, -120], [200, -60], [170, -30]], 12);
    for (let i = 0; i < 2600 * D; i++) {
      const t = rand() * (cc.length - 1), k = Math.floor(t), f = t - k;
      const a = cc[k], b2 = cc[Math.min(cc.length - 1, k + 1)];
      const th = 8 + 10 * Math.sin(Math.PI * (t / (cc.length - 1)));
      add(lerp(a[0], b2[0], f) + (rand() - 0.5) * 6, lerp(a[1], b2[1], f) + (rand() - 0.5) * th, (rand() - 0.5) * 120, 0.22);
    }
    /* --- thalamus (the core) and ventricles --- */
    setG((x, y, z) => [0, 0, sideOf(z) * 70], 0.05);
    for (let i = 0; i < 1800 * D; i++) {
      const [ux, uy, uz] = randDir();
      const side = rand() < 0.5 ? -1 : 1;
      add(C[0] + ux * 46, C[1] + 20 + uy * 30, side * 34 + uz * 26, 0.26);
    }
    setG((x, y, z) => [0, 0, sideOf(z) * 190], 0.05);
    const vent = splineOpen([[-120, -60], [-60, -100], [40, -104], [120, -80], [150, -20], [110, 40], [60, 70]], 10);
    for (let i = 0; i < 1400 * D; i++) {
      const t = rand() * (vent.length - 1), k = Math.floor(t), f = t - k;
      const a = vent[k], b2 = vent[Math.min(vent.length - 1, k + 1)];
      const side = rand() < 0.5 ? -1 : 1;
      add(lerp(a[0], b2[0], f) + (rand() - 0.5) * 8, lerp(a[1], b2[1], f) + (rand() - 0.5) * 8, side * (22 + rand() * 14), 0.15);
    }
    /* --- interior: sparse neural dust --- */
    setG((x, y, z) => [(x - C[0]) * 1.4, (y - C[1]) * 1.4, z * 1.4 + sideOf(z) * 200], 0.03);
    for (let i = 0; i < 3000 * D; i++) {
      const [ux, uy, uz] = randDir();
      const p = this.shapePoint(this.rC, ux, uy, uz, Math.cbrt(rand()) * 0.94);
      add(p[0], p[1], p[2], 0.03 + rand() * 0.04);
    }
    /* --- cerebellum: two lobes + vermis, horizontal folia --- */
    setG((x, y, z) => [this.exCerebellum[0], this.exCerebellum[1], sideOf(z) * 120 * Math.min(1, Math.abs(z) / 40)], 0.12);
    const [ccx, ccy] = this.cerebellumC, [crx, cry, crz] = this.cerebellumR;
    const nCb = Math.round(11000 * D);
    for (let i = 0; i < nCb; i++) {
      let [ux, uy, uz] = randDir();
      let sx = 1;
      const az = Math.abs(uz);
      if (az < 0.14) sx = 0.86 + az; // vermis notch
      let x = ccx + ux * crx * sx, y = ccy + uy * cry * sx, z = uz * crz * sx;
      if (uy < -0.55) y += (uy + 0.55) * 12; // flatter top under the tentorium
      const folia = 0.5 + 0.5 * Math.sin((y - ccy) * 0.42 + (x - ccx) * 0.05 + Math.sin(z * 0.03) * 1.5);
      if (rand() > 0.2 + 0.8 * Math.pow(folia, 3)) continue;
      const k = 1 + 0.03 * (folia - 0.5);
      x = ccx + (x - ccx) * k; y = ccy + (y - ccy) * k; z *= k;
      add(x, y, z, 0.14 + 0.7 * Math.pow(folia, 3));
    }
    // arbor vitae (white-matter tree inside the cerebellum)
    for (let i = 0; i < 1400 * D; i++) {
      const br = Math.floor(rand() * 7), t = rand();
      const ang = -0.9 + br * 0.3;
      const len = 60 + (br % 3) * 14;
      add(ccx - 40 + Math.cos(ang) * len * t, ccy + Math.sin(ang) * len * t * 0.8, (rand() - 0.5) * 120 * (1 - t * 0.5), 0.12);
    }
    /* --- brainstem: midbrain, pons bulge, medulla --- */
    setG(() => this.exStem, 0.15);
    const st = this.stemTop, sb = this.stemBottom;
    const axx = sb[0] - st[0], axy = sb[1] - st[1], al = Math.hypot(axx, axy);
    const tx = axx / al, ty = axy / al, nx = -ty, ny = tx;
    for (let i = 0; i < 4200 * D; i++) {
      const t = rand(), th = rand() * TAU;
      const r = lerp(40, 22, t) + 16 * Math.exp(-(((t - 0.3) / 0.14) ** 2)) * (Math.cos(th) < 0 ? 1 : 0.25);
      const cx = st[0] + axx * t, cy = st[1] + axy * t;
      const stripe = 0.5 + 0.5 * Math.sin(t * 70);
      add(cx + nx * Math.cos(th) * r, cy + ny * Math.cos(th) * r, Math.sin(th) * r * 1.1, 0.22 + 0.35 * stripe * (t < 0.5 ? 1 : 0.4));
    }
    /* --- spinal cord, conus and cauda equina --- */
    setG((x, y) => this.spineShift(y - this.stemBottom[1]), (x, y) => this.spineDelay(y - this.stemBottom[1]));
    for (let s = 0; s < this.spineLength; s += 1.2 / D) {
      const q = this.spineAt(s);
      if (s < this.conusS) {
        const r = s > this.conusS - 40 ? lerp(8, 2, (s - (this.conusS - 40)) / 40) : 8;
        const th = rand() * TAU;
        add(q.x + q.ax * Math.cos(th) * r, q.y + q.ay * Math.cos(th) * r, Math.sin(th) * r, 0.95);
      } else {
        const k = Math.floor(rand() * 12);
        const f = (s - this.conusS) / (this.spineLength - this.conusS);
        const spread = 2 + f * 10;
        const ang = (k / 12) * TAU;
        add(q.x + q.ax * Math.cos(ang) * spread, q.y + q.ay * Math.cos(ang) * spread, Math.sin(ang) * spread, 0.5);
      }
    }
    /* --- vertebrae --- */
    for (const v of this.vertebrae) this.addVertebra(v, add, rand, D, setG);
    /* --- spinal nerve roots leaving each level on both sides --- */
    for (const v of this.vertebrae) {
      if (v.region === 'coccyx') continue;
      const q = v.q;
      const rootSh = this.spineShift(v.s1 - 0.25 * v.len);
      setG((x, y, z) => [rootSh[0], rootSh[1], z * 0.9], this.spineDelay(v.s));
      const by = v.s1 - v.s; // exit just below the body, through the intervertebral foramen
      for (const side of [-1, 1]) {
        const n = Math.round(90 * D);
        for (let i = 0; i < n; i++) {
          const t = rand();
          const out = 10 + t * 70;
          const drop = by * 0.6 + t * t * 26;
          add(v.x + q.tx * drop + (rand() - 0.5) * 3, v.y + q.ty * drop + (rand() - 0.5) * 3, side * out, 0.28 * (1 - t * 0.6));
        }
      }
    }
    /* --- rib cage: ribs (flat bands with bright edges), costal cartilages and the sternum --- */
    if (o.ribs !== false && this.ribs) {
      for (const rib of this.ribs) {
        setG((x, y, z) => rib.off([x, y, z]), rib.dl);
        this.tubeCloud(rib.bone, 1.5 * D, (f) => (f < 0.08 ? 5 : 7.5), (f, u) => (Math.abs(u) > 0.8 ? 0.62 : 0.24) * (f > 0.94 ? 1.25 : 1), add, rand, true);
        if (rib.cart) this.tubeCloud(rib.cart, 0.9 * D, () => 6, (f, u) => (Math.abs(u) > 0.8 ? 0.32 : 0.1), add, rand, true);
      }
      const St = this.sternum;
      setG((x, y, z) => St.off([x, y, z]), St.dl);
      for (let i = 0; i < 2600 * D; i++) {
        const y = lerp(St.top, St.bot, rand()), u = rand() * 2 - 1;
        const edge = Math.abs(u) > 0.88 || y - St.top < 4 || St.bot - y < 4;
        add(St.x(y) + (rand() - 0.5) * 8, y, u * St.halfW(y), edge ? 0.6 : 0.2);
      }
    }
    if (o.organs !== false && this.organs) this.buildOrganCloud(add, setG, rand, D);
    if (o.arms !== false && this.arms) this.buildArmCloud(add, setG, rand, D);
    if (o.legs !== false && this.legs) this.buildLegCloud(add, setG, rand, D);
    if (o.nerves !== false) this.buildNerveCloud(add, setG, rand, D, o.ribs !== false, o.arms !== false, o.legs !== false);
    return { pos: new Float32Array(P), b: new Float32Array(B), off: new Float32Array(O), dl: new Float32Array(DLs), n: B.length };
  }
  addVertebra(v, add, rand, D, setG) {
    const q = v.q;
    const T = [q.tx, q.ty, 0], A = [q.ax, q.ay, 0], Z = [0, 0, 1];
    const vSh = this.spineShift(v.s), vDl = this.spineDelay(v.s);
    const bodySh = add3(vSh, mul3(A, 34)), archSh = add3(vSh, mul3(A, -30)), discSh = this.spineShift(v.s1 - 0.1 * v.len);
    setG(() => vSh, vDl);
    const at = (o) => [v.x + T[0] * o[0] + A[0] * o[1], v.y + T[1] * o[0] + A[1] * o[1], o[2]];
    // o = [along tangent, anterior offset, lateral]
    const put = (o, b) => { const p = at(o); add(p[0], p[1], p[2], b); };
    const bh = v.len * 0.7;
    if (v.region === 'sacral') {
      // fused wedge: wide at the top, narrow at the bottom, curving backwards
      const n = Math.round(2600 * D);
      for (let i = 0; i < n; i++) {
        const t = rand(), u = rand() * 2 - 1;
        const w = lerp(64, 16, t);
        const ant = 10 + 22 * (1 - t) - t * t * 14;
        const edge = Math.abs(u) > 0.93 || t < 0.04 || t > 0.97;
        const ridge = Math.abs(Math.sin(t * Math.PI * 4)) < 0.12 && Math.abs(u) < 0.75; // fused segment lines
        put([(t - 0.5) * v.len, ant + (rand() - 0.5) * 8, u * w], edge ? 0.62 : ridge ? 0.5 : 0.2);
      }
      // sacral foramina
      for (let k = 0; k < 4; k++) for (const side of [-1, 1]) {
        const t = 0.15 + k * 0.2, w = lerp(64, 16, t) * 0.5;
        for (let i = 0; i < 40 * D; i++) { const a = rand() * TAU; put([(t - 0.5) * v.len + Math.cos(a) * 5, 12, side * w + Math.sin(a) * 5], 0.55); }
      }
      return;
    }
    if (v.region === 'coccyx') {
      for (let k = 0; k < 4; k++) {
        const r = 8 - k * 1.5;
        for (let i = 0; i < 160 * D; i++) {
          const a = rand() * TAU, b = rand() * TAU;
          put([-v.len / 2 + 6 + k * 9 + Math.cos(a) * r * 0.6, 4 + Math.sin(a) * Math.cos(b) * r, Math.sin(a) * Math.sin(b) * r], 0.45);
        }
      }
      return;
    }
    const bw = v.bodyW, rx = bw / 2, rz = bw * 0.62, offA = 8 + rx;
    // vertebral body: elliptical cylinder in front of the cord, crisp end-plate rims
    setG(() => bodySh, vDl);
    const nBody = Math.round((bw * bh * 0.9) * D);
    for (let i = 0; i < nBody; i++) {
      const th = rand() * TAU, t = rand() * 2 - 1;
      const rim = Math.abs(t) > 0.9;
      const waist = 1 - 0.08 * (1 - t * t); // slightly concave sides
      put([t * bh / 2, offA + Math.cos(th) * rx * waist, Math.sin(th) * rz * waist], rim ? 0.72 : 0.3);
    }
    // end plates (filled ellipses, faint)
    for (const end of [-1, 1]) for (let i = 0; i < bw * 4 * D; i++) {
      const th = rand() * TAU, r = Math.sqrt(rand());
      put([end * bh / 2, offA + Math.cos(th) * rx * r, Math.sin(th) * rz * r], 0.16);
    }
    // intervertebral disc below the body: nucleus + annulus (floats in the gap when spread out)
    setG(() => discSh, vDl);
    const gap = v.len - bh;
    for (let i = 0; i < bw * 7 * D; i++) {
      const th = rand() * TAU, r = Math.sqrt(rand());
      const isRing = r > 0.82;
      put([bh / 2 + gap * (0.2 + rand() * 0.6), offA + Math.cos(th) * rx * 0.96 * r, Math.sin(th) * rz * 0.96 * r], isRing ? 0.34 : 0.1);
    }
    // neural arch: pedicles + laminae around the canal (behind the cord)
    setG(() => archSh, vDl);
    const rc = v.canal;
    for (let i = 0; i < 520 * D; i++) {
      const th = (rand() - 0.5) * Math.PI * 1.35; // posterior half-ring
      const t = (rand() * 2 - 1) * bh * 0.32;
      const rr = rc + 2 + rand() * 5;
      put([t, -Math.cos(th) * rr * 1.1 + 4, Math.sin(th) * rr * 1.35], 0.42);
    }
    // pedicles joining arch to body
    for (const side of [-1, 1]) for (let i = 0; i < 120 * D; i++) {
      const u = rand();
      put([(rand() - 0.5) * bh * 0.4, lerp(2, 10, u), side * (rc * 1.35 + (rand() - 0.5) * 4)], 0.38);
    }
    // spinous process: angled down and back
    const tilt = v.region === 'thoracic' ? 0.85 : v.region === 'cervical' ? 0.2 : 0.1;
    const spl = v.sp;
    for (let i = 0; i < spl * 9 * D; i++) {
      const u = rand();
      const thick = lerp(5, 2.5, u);
      const tipBifid = v.region === 'cervical' && u > 0.8 ? (rand() < 0.5 ? -1 : 1) * 5 : 0;
      put([u * spl * tilt * 0.9 + (rand() - 0.5) * thick, -(rc * 1.25 + u * spl) + (rand() - 0.5) * thick, tipBifid + (rand() - 0.5) * thick * 1.3], u > 0.88 ? 0.62 : 0.4);
    }
    // transverse processes (sideways) + superior articular facets
    setG((x, y, z) => [archSh[0], archSh[1], archSh[2] + z * 0.6], vDl);
    for (const side of [-1, 1]) {
      for (let i = 0; i < v.tp * 6 * D; i++) {
        const u = rand();
        const thick = lerp(5, 3, u);
        const back = v.region === 'thoracic' ? u * 10 : u * 3;
        put([(rand() - 0.5) * thick + (v.region === 'thoracic' ? -u * 4 : 0), -(rc * 0.9 + back) + (rand() - 0.5) * thick, side * (rc * 1.2 + u * v.tp)], u > 0.9 ? 0.6 : 0.36);
      }
      for (let i = 0; i < 70 * D; i++) {
        const a = rand() * TAU;
        put([-bh * 0.42 + Math.cos(a) * 4, -(rc * 1.05) + Math.sin(a) * 4, side * rc * 1.45], 0.5);
      }
      // cervical vertebrae have a foramen in each transverse process
      if (v.region === 'cervical') for (let i = 0; i < 40 * D; i++) {
        const a = rand() * TAU;
        put([Math.cos(a) * 4, -rc * 0.4 + Math.sin(a) * 2, side * (rc * 1.2 + v.tp * 0.55) + Math.sin(a) * 4], 0.5);
      }
    }
  }
}

/* ------------------------------------------------------------------ layout */

function bfs(start, adj, allowed) {
  const seen = new Map([[start, 0]]);
  const q = [start];
  for (let h = 0; h < q.length; h++) {
    const id = q[h];
    for (const n of adj.get(id) || []) {
      if (seen.has(n) || (allowed && !allowed.has(n))) continue;
      seen.set(n, seen.get(id) + 1);
      q.push(n);
    }
  }
  return seen;
}

function computeLayout3D(graph, A, s) {
  const { nodes, adj, mainId } = graph;
  const pos = new Map();
  const ids = [...nodes.keys()];
  if (!ids.length || !nodes.has(mainId)) return { pos, brainIds: [], spineIds: [], maxDepth: 0, heartId: null, organIds: new Map() };
  const heartId = s.showHeart !== false && A.heart && graph.heartId && graph.heartId !== mainId && nodes.has(graph.heartId) ? graph.heartId : null;
  const organIds = new Map();
  if (s.showOrgans !== false && s.organNotes !== false && A.organMap && graph.organIds) {
    for (const [key, id] of graph.organIds) if (A.organMap.has(key) && id && id !== mainId && id !== heartId && nodes.has(id) && ![...organIds.values()].includes(id)) organIds.set(key, id);
  }
  const organSet = new Set(organIds.values());
  const armIds = [[], []];
  if (s.showArms !== false && s.armNotes !== false && A.arms && graph.armIds) {
    const n = clamp(Math.round(s.armCount || 8), 0, A.arms[0].slots.length);
    const taken = new Set([mainId, heartId, ...organSet]);
    [graph.armIds.right, graph.armIds.left].forEach((list, k) => {
      for (const id of list || []) { if (armIds[k].length >= n) break; if (nodes.has(id) && !taken.has(id)) { armIds[k].push(id); taken.add(id); } }
    });
  }
  const armSet = new Set([...armIds[0], ...armIds[1]]);
  const name = (id) => (nodes.get(id).name || id).toLowerCase();
  const byName = (a, b) => (name(a) < name(b) ? -1 : name(a) > name(b) ? 1 : 0);

  /* 1. spine set */
  const spineSet = new Set();
  if (s.spineMode === 'disconnected') {
    const reach = bfs(mainId, adj, null);
    for (const id of ids) if (!reach.has(id)) spineSet.add(id);
  } else if (s.spineMode === 'newest') {
    ids.filter((i) => i !== mainId).sort((a, b) => nodes.get(b).ctime - nodes.get(a).ctime)
      .slice(0, Math.max(0, s.spineNewestCount | 0)).forEach((i) => spineSet.add(i));
  } else if (s.spineMode === 'folder') {
    const prefixes = (s.spineFolders || '').split(',').map((t) => t.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
    for (const id of ids) if (prefixes.some((p) => id === p || id.startsWith(p + '/'))) spineSet.add(id);
  }
  spineSet.delete(mainId);
  if (heartId) spineSet.delete(heartId);
  for (const id of organSet) spineSet.delete(id);
  for (const id of armSet) spineSet.delete(id);

  /* 2. BFS tree from the Main Note: depth = shell, branch span = region */
  const brainIds = ids.filter((i) => !spineSet.has(i));
  const brainSet = new Set(brainIds);
  const depth = new Map([[mainId, 0]]);
  const children = new Map();
  const order = [mainId];
  for (let h = 0; h < order.length; h++) {
    const id = order[h];
    const nb = [...(adj.get(id) || [])].filter((n) => brainSet.has(n) && !depth.has(n)).sort(byName);
    const ch = [];
    for (const n of nb) { if (depth.has(n)) continue; depth.set(n, depth.get(id) + 1); ch.push(n); order.push(n); }
    children.set(id, ch);
  }
  let maxDepth = 0;
  for (const d of depth.values()) maxDepth = Math.max(maxDepth, d);
  const unreached = brainIds.filter((i) => !depth.has(i)).sort(byName);
  if (unreached.length) { maxDepth += 1; unreached.forEach((i) => depth.set(i, maxDepth)); }
  const size = new Map();
  for (let h = order.length - 1; h >= 0; h--) {
    let sz = 1;
    for (const c of children.get(order[h]) || []) sz += size.get(c);
    size.set(order[h], sz);
  }
  const uOf = new Map();
  const span = new Map([[mainId, [0, 1]]]);
  for (const id of order) {
    const [a0, a1] = span.get(id);
    uOf.set(id, (a0 + a1) / 2);
    const ch = children.get(id) || [];
    const tot = ch.reduce((t, c) => t + size.get(c), 0);
    let a = a0;
    for (const c of ch) { const w = ((a1 - a0) * size.get(c)) / tot; span.set(c, [a, a + w]); a += w; }
  }
  unreached.forEach((id, i) => uOf.set(id, (i + 0.5) / unreached.length));

  /* 3. 3D slots: shells by depth; within a shell, a Fibonacci sphere ordered front-to-back, so
        notes that share a branch (adjacent u) end up next to each other. */
  const others = brainIds.filter((i) => i !== mainId && i !== heartId && !organSet.has(i) && !armSet.has(i)).sort((a, b) => depth.get(a) - depth.get(b) || uOf.get(a) - uOf.get(b));
  const N = others.length;
  const pts = [[A.C[0], A.C[1], 0]];
  const ptIds = [mainId];
  let k = 0;
  while (k < N) {
    const d = depth.get(others[k]);
    let e = k;
    while (e < N && depth.get(others[e]) === d) e++;
    const group = others.slice(k, e);
    const m = group.length;
    const rot = mulberry(d * 7919 + 13);
    const phase = rot() * TAU;
    group.forEach((id, j) => {
      const i = k + j;
      const fy = 1 - 2 * (j + 0.5) / m; // runs front (-x) to back (+x)
      const rr = Math.sqrt(1 - fy * fy);
      const ph = j * GOLDEN_ANGLE + phase;
      const ux = -fy, uy = rr * Math.cos(ph), uz = rr * Math.sin(ph);
      const hr = mulberry(hashStr(id));
      const rho = clamp(0.2 + 0.72 * Math.cbrt((i + 0.5) / N) + (hr() - 0.5) * 0.06, 0.18, 0.92);
      pts.push(A.shapePoint(A.rP, ux, uy, uz, rho));
      ptIds.push(id);
    });
    k = e;
  }

  /* 4. relax: keep notes apart and inside the skull */
  const vol = (4 / 3) * Math.PI * 420 * 260 * A.W;
  const spacing = Math.cbrt(vol / Math.max(1, N));
  const minD = clamp(spacing * 0.7, 18, 70);
  for (let it = 0; it < 24; it++) {
    const grid = new Map();
    const key = (x, y, z) => Math.floor(x / minD) + ',' + Math.floor(y / minD) + ',' + Math.floor(z / minD);
    pts.forEach((p, i) => { const kk = key(p[0], p[1], p[2]); if (!grid.has(kk)) grid.set(kk, []); grid.get(kk).push(i); });
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const gx = Math.floor(p[0] / minD), gy = Math.floor(p[1] / minD), gz = Math.floor(p[2] / minD);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) for (let oz = -1; oz <= 1; oz++) {
        const cell = grid.get((gx + ox) + ',' + (gy + oy) + ',' + (gz + oz));
        if (!cell) continue;
        for (const j of cell) {
          if (j <= i) continue;
          const q = pts[j];
          let dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
          let dd = Math.hypot(dx, dy, dz);
          const need = (i === 0 || j === 0) ? minD * 1.6 : minD;
          if (dd >= need) continue;
          if (dd < 1e-3) { dx = 1; dy = 0; dz = 0; dd = 1; }
          const push = (need - dd) * 0.5;
          const ux = dx / dd, uy = dy / dd, uz = dz / dd;
          if (i !== 0) { p[0] -= ux * push; p[1] -= uy * push; p[2] -= uz * push; }
          if (j !== 0) { q[0] += ux * push; q[1] += uy * push; q[2] += uz * push; }
        }
      }
    }
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i];
      const rho = A.shapeRho(A.rP, p[0], p[1], p[2]);
      if (rho > 0.92) {
        const f = 0.92 / rho;
        p[0] = A.C[0] + (p[0] - A.C[0]) * f; p[1] = A.C[1] + (p[1] - A.C[1]) * f; p[2] *= f;
      }
    }
  }
  ptIds.forEach((id, i) => {
    const [x, y, z] = pts[i];
    pos.set(id, { x, y, z, zone: 'brain', depth: depth.get(id), lobe: id === mainId ? 'core' : A.lobeAt(x, y, z) });
  });

  /* 5. spine: oldest at C1, each newer note one vertebra lower; then the ribs; then the spinal nerves */
  const spineIds = [...spineSet];
  const cmp = {
    created: (a, b) => nodes.get(a).ctime - nodes.get(b).ctime || byName(a, b),
    modified: (a, b) => nodes.get(a).mtime - nodes.get(b).mtime || byName(a, b),
    name: byName,
  }[s.spineOrder] || ((a, b) => nodes.get(a).ctime - nodes.get(b).ctime);
  spineIds.sort(cmp);
  const V = A.vertebrae.length;
  const RS = s.showRibs !== false && A.ribSlots ? A.ribSlots.length : 0;
  spineIds.forEach((id, i) => {
    if (i < V) {
      const v = A.vertebrae[i];
      pos.set(id, { x: v.x, y: v.y, z: 0, zone: 'spine', vertebra: i, lobe: 'spine', s: v.s, depth: null });
    } else if (i < V + RS) {
      const sl = A.ribSlots[i - V], rib = A.ribs[sl.rib];
      pos.set(id, { x: sl.p[0], y: sl.p[1], z: sl.p[2], zone: 'rib', rib: sl.rib, ribNo: rib.k, side: rib.side, slot: sl.j, vertebra: rib.vi, lobe: 'rib', s: rib.v.s, depth: null });
    } else {
      const o = i - V - RS;
      const round = Math.floor(o / (V * 2));
      const within = o % (V * 2);
      const vi = within >> 1;
      const side = within & 1 ? 1 : -1;
      const [x, y, z] = A.nerveSlot(vi, side, round);
      pos.set(id, { x, y, z, zone: 'nerve', vertebra: vi, side, slot: round, lobe: 'nerve', s: A.vertebrae[vi].s, depth: null });
    }
  });
  if (heartId) {
    const c = A.heart.C;
    pos.set(heartId, { x: c[0], y: c[1], z: c[2], zone: 'heart', lobe: 'heart', s: A.heart.s, depth: depth.has(heartId) ? depth.get(heartId) : null });
  }
  for (const [key, id] of organIds) {
    const O = A.organMap.get(key), c = O.C;
    pos.set(id, { x: c[0], y: c[1], z: c[2], zone: 'organ', organ: key, lobe: key, s: O.s, depth: depth.has(id) ? depth.get(id) : null });
  }
  armIds.forEach((list, k) => {
    const arm = A.arms[k];
    list.forEach((id, i) => {
      const sl = arm.slots[i];
      pos.set(id, { x: sl.p[0], y: sl.p[1], z: sl.p[2], zone: 'arm', lobe: 'arm', side: arm.side, slot: i, bone: sl.bone, armUse: k === 0 ? 'opened' : 'changed', armOff: sl.off, armDl: sl.dl, s: A.vertebrae[9].s, depth: depth.has(id) ? depth.get(id) : null });
    });
  });
  return { pos, brainIds, spineIds, maxDepth, heartId, organIds, armIds };
}

/* ------------------------------------------------------------------ renderer */

class HoloRenderer {
  constructor(host, opts) {
    this.host = host;
    this.opts = opts;
    this.A = new Anatomy3D();
    this.nodes = new Map();
    this.edges = [];
    this.adj = new Map();
    this.mainId = null;
    this.activeId = null;
    this.hover = null;
    this.searchHits = new Set();
    this.cam = { yaw: -0.62, pitch: 0.16, dist: 2600, tx: 40, ty: 500, tz: 0 };
    this.explode = 0;
    this.explodeOn = false;
    this.heartId = null;
    this.beatV = 0; this.beatA = 0; this.waveOn = false; this.waveD = 0; this.beatPh = 0;
    this.camTarget = null;
    this.pulses = [];
    this.cordPulses = [];
    this.time = 0;
    this.last = 0;
    this.intro = 0;
    this.lastInteract = -10;
    this.hasData = false;
    this.dirty = true;
    this.pointers = new Map();
    this.sprites = new Map();
    this.systemReduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.buildDom();
    this.applySettings();
    this.resize();
    this.start();
  }
  get s() { return this.opts.getSettings(); }
  get reduceMotion() { return this.systemReduceMotion && this.s.respectReducedMotion !== false; }

  /* ---------- DOM ---------- */
  el(tag, cls, parent) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (parent) parent.appendChild(e);
    return e;
  }
  buildDom() {
    const h = this.host;
    h.classList.add('brain-graph-host');
    this.canvas = this.el('canvas', 'brain-graph-canvas', h);
    this.ctx = this.canvas.getContext('2d');
    this.pcan = document.createElement('canvas');
    this.pctx = this.pcan.getContext('2d');

    const bar = this.el('div', 'brain-graph-toolbar', h);
    const btn = (icon, title, fn) => {
      const b = this.el('button', 'brain-graph-btn clickable-icon', bar);
      b.setAttribute('aria-label', title);
      b.title = title;
      this.opts.setIcon(b, icon);
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(b); });
      return b;
    };
    btn('brain', 'Fit brain', () => this.fit('brain'));
    btn('maximize', 'Fit brain and spine', () => this.fit('all'));
    btn('crosshair', 'Focus the Main Note', () => this.flyTo(this.mainId));
    this.rotBtn = btn('rotate-3d', 'Toggle auto-rotate', () => {
      this.rotateOff = !this.rotateOff;
      this.rotBtn.classList.toggle('is-off', this.rotateOff);
      this.flash(this.rotateOff ? 'Auto-rotate off' : 'Auto-rotate on');
    });
    this.explodeBtn = btn('expand', 'Spread everything out (exploded view)', () => this.toggleExplode());
    this.labelsBtn = btn('type', 'Cycle labels: smart / always / hover only', () => {
      const order = ['smart', 'always', 'hover'];
      const cur = this.labelsOverride || this.s.labels;
      this.labelsOverride = order[(order.indexOf(cur) + 1) % order.length];
      this.flash('Labels: ' + this.labelsOverride);
      this.dirty = true;
    });
    this.pulseBtn = btn('zap', 'Toggle synapse pulses', () => {
      this.pulsesOff = !this.pulsesOff;
      this.pulseBtn.classList.toggle('is-off', this.pulsesOff);
      this.flash(this.pulsesOff ? 'Pulses paused' : 'Pulses on');
    });
    btn('star', 'Make the active note the Main Note', () => this.opts.onAction && this.opts.onAction('set-main'));
    this.settingsBtn = btn('settings', 'Settings', () => this.opts.onAction && this.opts.onAction('settings'));
    this.search = this.el('input', 'brain-graph-search', bar);
    this.search.type = 'search';
    this.search.placeholder = 'Find a note…';
    this.search.addEventListener('input', () => this.runSearch(false));
    this.search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { this.runSearch(true); e.preventDefault(); }
      if (e.key === 'Escape') { this.search.value = ''; this.runSearch(false); }
    });
    this.legend = this.el('div', 'brain-graph-legend', h);
    this.tooltip = this.el('div', 'brain-graph-tooltip', h);
    this.toast = this.el('div', 'brain-graph-toast', h);
    this.empty = this.el('div', 'brain-graph-empty', h);
    this.empty.textContent = 'No notes yet. Create a note and watch it climb the spine.';

    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    c.addEventListener('pointermove', (e) => this.onPointerMove(e));
    c.addEventListener('pointerup', (e) => this.onPointerUp(e));
    c.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    c.addEventListener('pointerleave', () => { if (!this.pointers.size) this.setHover(null); });
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    c.addEventListener('dblclick', (e) => { if (!this.pick(e)) this.fit(this.s.initialFit); });
    c.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.dragMoved) return;
      const n = this.pick(e);
      if (n && this.opts.onContext) this.opts.onContext(n.id, e);
    });
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.resize());
      this.ro.observe(h);
    }
  }
  flash(msg) {
    this.toast.textContent = msg;
    this.toast.classList.add('is-shown');
    clearTimeout(this.toastT);
    this.toastT = setTimeout(() => this.toast.classList.remove('is-shown'), 1400);
  }
  destroy() {
    this.stop();
    if (this.ro) this.ro.disconnect();
    clearTimeout(this.toastT);
    this.host.textContent = '';
    this.host.classList.remove('brain-graph-host');
  }

  /* ---------- settings ---------- */
  applySettings() {
    const s = this.s;
    if (this.settingsBtn) {
      const nm = (s.displayName || '').trim() || DEFAULT_NAME;
      this.settingsBtn.title = nm + ' settings';
      this.settingsBtn.setAttribute('aria-label', nm + ' settings');
    }
    this.tint = tintRGB(s.tint);
    this.heartRGB = parseColor(s.heartColor || DEFAULT_SETTINGS.heartColor);
    this.veinRGB = parseColor(s.veinColor || DEFAULT_SETTINGS.veinColor);
    this.sprites.clear();
    this.buildLut();
    const opts = { ribs: s.showRibs !== false, organs: s.showOrgans !== false, nerves: s.showNerves !== false, arms: s.showArms !== false, legs: s.showLegs !== false };
    const ck = [s.detail, opts.ribs, opts.organs, opts.nerves, opts.arms, opts.legs].join('|');
    if (this.cloudKey !== ck) {
      this.cloud = this.A.buildCloud(s.detail, opts);
      this.cloudKey = ck;
      this.cloudOpts = opts;
    }
    const hk = s.showHeart === false ? 'off' : String(s.detail);
    if (this.heartKey !== hk) {
      this.heartCloud = s.showHeart === false ? null : this.A.buildHeartCloud(s.detail);
      this.heartKey = hk;
    }
    for (const n of this.nodes.values()) this.styleNode(n);
    this.updateLegend();
    this.dirty = true;
  }
  makeLut(rgb, whiten) {
    // luminance -> packed RGBA (little-endian ABGR); soft tone curve keeps dense areas from clipping
    const lut = new Uint32Array(1024);
    const [r, g, b] = rgb;
    for (let i = 0; i < 1024; i++) {
      const L = (i / 1023) * 6;
      const t = 1 - Math.exp(-L * 1.1);
      const hot = Math.max(0, t - 0.8) * 2.5 * whiten; // the brightest areas go toward white
      const R = Math.round(clamp(lerp(r, 255, hot) * t, 0, 255));
      const G = Math.round(clamp(lerp(g, 255, hot) * t, 0, 255));
      const B = Math.round(clamp(lerp(b, 255, hot) * t, 0, 255));
      lut[i] = ((255 << 24) | (B << 16) | (G << 8) | R) >>> 0;
    }
    return lut;
  }
  buildLut() {
    this.lut = this.makeLut(this.tint, 1);
    this.lutH = this.makeLut(this.heartRGB, 0.45);
    this.lutV = this.makeLut(this.veinRGB, 0.45);
  }
  shadowSprite() {
    if (this._shadow) return this._shadow;
    const c = document.createElement('canvas');
    c.width = c.height = 96;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(48, 48, 0, 48, 48, 48);
    gr.addColorStop(0, 'rgba(0,0,0,0.95)');
    gr.addColorStop(0.45, 'rgba(0,0,0,0.6)');
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, 96, 96);
    this._shadow = c;
    return c;
  }
  sprite(rgb) {
    rgb = rgb || this.tint;
    const key = rgb.join(',');
    let c = this.sprites.get(key);
    if (c) return c;
    c = document.createElement('canvas');
    c.width = c.height = 96;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(48, 48, 0, 48, 48, 48);
    gr.addColorStop(0, rgbaStr(rgb, 1));
    gr.addColorStop(0.16, rgbaStr(rgb, 0.6));
    gr.addColorStop(0.42, rgbaStr(rgb, 0.16));
    gr.addColorStop(1, rgbaStr(rgb, 0));
    g.fillStyle = gr;
    g.fillRect(0, 0, 96, 96);
    this.sprites.set(key, c);
    return c;
  }

  /* ---------- data ---------- */
  setData(graph) {
    const s = this.s;
    const L = computeLayout3D(graph, this.A, s);
    this.layout = L;
    this.mainId = graph.mainId;
    this.heartId = L.heartId || null;
    this.organIds = L.organIds || new Map();
    const first = !this.hasData;
    const seen = new Set();
    let birthIdx = 0;
    for (const [id, info] of graph.nodes) {
      const p = L.pos.get(id);
      if (!p) continue;
      seen.add(id);
      let n = this.nodes.get(id);
      if (!n) {
        n = { id, x: p.x, y: p.y, z: p.z, appear: 0, flash: 0, phase: (hashStr(id) % 1000) / 1000 * TAU, dying: false };
        if (first) {
          n.delay = p.zone === 'brain' ? 0.6 + (p.depth || 0) * 0.25 + ((hashStr(id) % 100) / 100) * 0.2 : 1.0 + (p.vertebra || 0) * 0.05 + (p.slot || 0) * 0.1;
        } else if (s.birthAnimation && !this.reduceMotion) {
          const route = p.zone === 'brain' ? [...this.A.cordRoute(0), this.A.stemTop, [p.x, p.y, p.z]] : [...this.A.cordRoute(p.s || 0), [p.x, p.y, p.z]];
          let len = 0;
          for (let i = 1; i < route.length; i++) len += Math.hypot(route[i][0] - route[i - 1][0], route[i][1] - route[i - 1][1], route[i][2] - route[i - 1][2]);
          n.birth = { route, t: -birthIdx * 0.18, len };
          n.x = route[0][0]; n.y = route[0][1]; n.z = route[0][2];
          n.appear = 1; n.delay = 0;
          birthIdx++;
        } else n.delay = 0;
        this.nodes.set(id, n);
      }
      n.dying = false;
      n.name = info.name;
      n.folder = info.folder;
      n.ctime = info.ctime;
      n.mtime = info.mtime;
      n.tx = p.x; n.ty = p.y; n.tz = p.z;
      const xo = this.nodeExplode(p, id === graph.mainId);
      n.ox = xo.o[0]; n.oy = xo.o[1]; n.oz = xo.o[2]; n.dl = xo.dl;
      n.zone = p.zone; n.depth = p.depth; n.lobe = p.lobe; n.vertebra = p.vertebra; n.side = p.side; n.slot = p.slot;
      n.organ = p.organ; n.rib = p.rib; n.ribNo = p.ribNo; n.bone = p.bone; n.armUse = p.armUse;
      n.degree = (graph.adj.get(id) || new Set()).size;
      n.isMain = id === graph.mainId;
      if (n.birth) n.birth.route[n.birth.route.length - 1] = [p.x, p.y, p.z];
    }
    for (const [id, n] of this.nodes) if (!seen.has(id)) { n.dying = true; n.birth = null; }
    this.crowd = clamp(Math.sqrt(80 / Math.max(1, graph.nodes.size)), 0.42, 1);
    for (const n of this.nodes.values()) this.styleNode(n);
    this.edges = [];
    this.adj = new Map();
    for (const [a, set] of graph.adj) {
      for (const b of set) {
        if (a >= b) continue;
        const na = this.nodes.get(a), nb = this.nodes.get(b);
        if (!na || !nb || na.dying || nb.dying) continue;
        this.edges.push({ a: na, b: nb });
        if (!this.adj.has(a)) this.adj.set(a, new Set());
        if (!this.adj.has(b)) this.adj.set(b, new Set());
        this.adj.get(a).add(b); this.adj.get(b).add(a);
      }
    }
    const live = new Set(this.edges);
    this.pulses = this.pulses.filter((p) => live.has(p.e));
    this.empty.toggleClass ? this.empty.toggleClass('is-hidden', graph.nodes.size > 0) : this.empty.classList.toggle('is-hidden', graph.nodes.size > 0);
    this.updateLegend();
    if (first) {
      this.hasData = true;
      this.intro = this.reduceMotion ? 99 : 0;
      this.fit(s.initialFit, true);
    }
    if (this.hover && !this.nodes.has(this.hover.id)) this.setHover(null);
    this.dirty = true;
  }
  /** Where a note goes (offset at full spread) in the exploded view, and its start delay. */
  nodeExplode(p, isMain) {
    const A = this.A;
    if (p.zone === 'heart') return { o: A.heart.off, dl: 0.3 };
    if (p.zone === 'organ') { const O = A.organMap.get(p.organ); return { o: O.off, dl: O.dl }; }
    if (p.zone === 'arm') return { o: p.armOff, dl: p.armDl };
    if (p.zone === 'rib') { const rib = A.ribs[p.rib]; return { o: rib.off([p.x, p.y, p.z]), dl: rib.dl }; }
    if (p.zone === 'spine' || p.zone === 'nerve') {
      const v = A.vertebrae[p.vertebra], sh = A.spineShift(v.s);
      return { o: [sh[0], sh[1], p.zone === 'nerve' ? p.z * 1.2 : 0], dl: A.spineDelay(v.s) };
    }
    const C = A.C;
    if (isMain) return { o: [0, 0, 0], dl: 0 };
    if (p.lobe === 'core') return { o: [(p.x - C[0]) * 2.4, (p.y - C[1]) * 2.4, p.z * 2.4], dl: 0.03 };
    if (p.lobe === 'cerebellum') {
      const cc = A.cerebellumC;
      return { o: [A.exCerebellum[0] + (p.x - cc[0]) * 1.1, A.exCerebellum[1] + (p.y - cc[1]) * 1.1, p.z * 1.1 + (p.z < 0 ? -1 : 1) * 120], dl: 0.12 };
    }
    const lo = A.lobeOffset(p.lobe, clamp(p.z / 70, -1, 1));
    return { o: [lo[0] + (p.x - C[0]) * 1.25, lo[1] + (p.y - C[1]) * 1.25, lo[2] + p.z * 1.25], dl: 0.05 };
  }
  /** Eased spread amount (0..~1.06) for something with start delay dl. */
  exK(dl) { return exEase(this.explode * 1.5 - (dl || 0)); }
  toggleExplode(on) {
    this.explodeOn = on == null ? !this.explodeOn : !!on;
    if (this.explodeBtn) this.explodeBtn.classList.toggle('is-on', this.explodeOn);
    this.flash(this.explodeOn ? 'Spread out' : 'Back together');
    const t = this.fitTarget(this.lastFit || this.s.initialFit, this.explodeOn ? 1 : 0);
    if (this.reduceMotion) {
      this.explode = this.explodeOn ? 1 : 0;
      Object.assign(this.cam, t);
      this.camTarget = null;
    } else {
      // swing to the nearest three-quarter angle ahead, where both the split hemispheres and the lobes show
      const q = Math.PI / 2, base = this.cam.yaw + (this.explodeOn ? 0.55 : 0.35);
      const yaw = Math.round((base - Math.PI / 4) / q) * q + Math.PI / 4;
      this.camTarget = Object.assign({}, t, { yaw, pitch: this.explodeOn ? 0.34 : 0.16 });
    }
    this.lastInteract = this.time;
    this.dirty = true;
  }
  styleNode(n) {
    const s = this.s;
    if (n.zone === 'heart') { n.r = 15 * s.nodeScale; return; }
    if (n.zone === 'organ') { n.r = 12 * s.nodeScale; return; }
    n.r = (n.isMain ? 20 : (6.5 + Math.min(12, Math.sqrt(n.degree || 0) * 2.6)) * (this.crowd || 1)) * s.nodeScale;
  }
  updateLegend() {
    const L = this.legend;
    if (!L) return;
    L.textContent = '';
    const main = this.mainId && this.nodes.get(this.mainId);
    this.el('div', 'brain-graph-legend-title', L).textContent = main ? 'Main Note: ' + main.name : 'Main Note: none';
    const heart = this.heartId && this.nodes.get(this.heartId);
    if (heart) {
      const hr = this.el('div', 'brain-graph-legend-heart', L);
      hr.textContent = '\u2665 Heart: ' + heart.name;
      hr.style.color = rgbaStr(this.heartRGB.map((c) => Math.round(lerp(c, 255, 0.35))), 1);
    }
    const live = [...this.nodes.values()].filter((n) => !n.dying);
    const brain = live.filter((n) => n.zone === 'brain').length;
    const spine = live.filter((n) => n.zone === 'spine' || n.zone === 'nerve').length;
    const ribs = live.filter((n) => n.zone === 'rib').length;
    const organs = live.filter((n) => n.zone === 'organ').length;
    const vert = live.filter((n) => n.zone === 'spine').length;
    const V = this.A.vertebrae.length;
    this.el('div', 'brain-graph-legend-row', L).textContent = `${brain} notes in the brain`;
    if (organs) this.el('div', 'brain-graph-legend-row', L).textContent = `${organs} in the organs`;
    this.el('div', 'brain-graph-legend-row', L).textContent = `${spine} on the spine · ${vert}/${V} vertebrae lit`;
    if (ribs) this.el('div', 'brain-graph-legend-row', L).textContent = `${ribs} on the ribs`;
    const opened = live.filter((n) => n.zone === 'arm' && n.armUse === 'opened').length, changed = live.filter((n) => n.zone === 'arm' && n.armUse === 'changed').length;
    if (opened + changed) this.el('div', 'brain-graph-legend-row', L).textContent = `${opened + changed} in the arms · ${opened} opened, ${changed} changed lately`;
    this.el('div', 'brain-graph-legend-row', L).textContent = `${this.edges.length} synapses (links)`;
    this.el('div', 'brain-graph-legend-stats', L).textContent = 'Drag to rotate · Shift/right-drag to pan · Scroll to zoom';
  }

  /* ---------- camera ---------- */
  resize() {
    const r = this.host.getBoundingClientRect();
    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    const firstSize = !this.w || this.w <= 1;
    this.w = w; this.h = h; this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    // point layer: rendered at a resolution between CSS and device pixels
    const ps = Math.min(dpr, 1.5);
    this.ps = ps;
    this.pw = Math.max(1, Math.round(w * ps));
    this.ph = Math.max(1, Math.round(h * ps));
    this.pcan.width = this.pw; this.pcan.height = this.ph;
    this.img = this.pctx.createImageData(this.pw, this.ph);
    this.u32 = new Uint32Array(this.img.data.buffer);
    this.acc = new Float32Array(this.pw * this.ph);
    this.accH = new Float32Array(this.pw * this.ph);
    this.accV = new Float32Array(this.pw * this.ph);
    if (firstSize && this.hasData) this.fit(this.s.initialFit, true);
    this.dirty = true;
  }
  focal() { return Math.min(this.w, this.h) * 1.15; }
  fitTarget(mode, ex) {
    if (ex == null) ex = this.explodeOn ? 1 : 0;
    const f = this.focal();
    // where the notes end up (at this spread), so nothing is cut off
    const ext = (keep) => {
      let y0 = Infinity, y1 = -Infinity, r = 0;
      for (const n of this.nodes.values()) {
        if (n.dying || !keep(n)) continue;
        const x = n.tx + (n.ox || 0) * ex, y = n.ty + (n.oy || 0) * ex, z = n.tz + (n.oz || 0) * ex;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        r = Math.max(r, Math.hypot(x - 60, z));
      }
      return { y0, y1, r };
    };
    if (mode === 'brain') {
      const cy = 10 + 60 * ex, e = ext((n) => n.zone === 'brain');
      const halfH = Math.max(420 + 500 * ex, cy - e.y0 + 50, e.y1 - cy + 50);
      const halfW = Math.max(560 + 640 * ex, e.r + 60);
      const dist = Math.max(halfW / (0.46 * this.w), halfH / (0.42 * (this.h - 50))) * f;
      return { tx: 40 + 80 * ex, ty: cy, tz: 0, dist };
    }
    let extraX = 0;
    for (const n of this.nodes.values()) if (n.zone === 'nerve') extraX = Math.max(extraX, Math.abs(n.tz) * (1 + 0.7 * ex));
    const A = this.A;
    const legs = this.cloudOpts && this.cloudOpts.nerves ? 120 : 0;
    const top = -380 - 300 * ex, bottom = A.stemBottom[1] + A.spineLength + 30 + legs + ex * (A.exSpineBase + A.vertebrae.length * A.exGap);
    const e = ext(() => true);
    const armLow = this.cloudOpts && this.cloudOpts.arms && A.armBottom ? A.armBottom + 120 + ex * (A.arms[0].shY + 300) : -Infinity;
    const legLow = this.cloudOpts && this.cloudOpts.legs && A.legBottom ? A.legBottom + 60 + ex * (A.legShift + 320) : -Infinity;
    const top2 = Math.min(top, e.y0 - 50), bottom2 = Math.max(bottom, e.y1 + 50, armLow, legLow);
    const halfH = (bottom2 - top2) / 2;
    const arms = this.cloudOpts && this.cloudOpts.arms && A.armReach ? A.armReach + 80 + 420 * ex : 0;
    const halfW = Math.max(560 + 560 * ex + extraX * 0.5, e.r + 60, arms);
    const dist = Math.max(halfW / (0.46 * this.w), halfH / (0.44 * (this.h - 50))) * f;
    return { tx: 60, ty: (top2 + bottom2) / 2 + 20, tz: 0, dist };
  }
  fit(mode, instant) {
    if (!this.w || this.w <= 1) return;
    this.lastFit = mode || 'all';
    const t = this.fitTarget(this.lastFit);
    if (instant) Object.assign(this.cam, t), this.camTarget = null;
    else this.camTarget = Object.assign({}, t);
    this.dirty = true;
  }
  flyTo(id) {
    const n = id && this.nodes.get(id);
    if (!n) return;
    const k = this.exK(n.dl);
    this.camTarget = { tx: n.tx + (n.ox || 0) * k, ty: n.ty + (n.oy || 0) * k, tz: n.tz + (n.oz || 0) * k, dist: Math.min(this.cam.dist, this.fitTarget('brain', 0).dist * 0.55) };
    this.lastInteract = this.time;
  }
  setupProjection() {
    const c = this.cam;
    this.cy = Math.cos(c.yaw); this.sy = Math.sin(c.yaw);
    this.cp = Math.cos(c.pitch); this.sp = Math.sin(c.pitch);
    this.f = this.focal();
  }
  /** Returns [sx, sy, depth] in CSS pixels. */
  project(x, y, z) {
    const c = this.cam;
    x -= c.tx; y -= c.ty; z -= c.tz;
    const x1 = x * this.cy - z * this.sy, z1 = x * this.sy + z * this.cy;
    const y2 = y * this.cp - z1 * this.sp, z2 = y * this.sp + z1 * this.cp;
    const d = z2 + c.dist;
    const inv = this.f / Math.max(d, 1);
    return [this.w / 2 + x1 * inv, this.h / 2 + y2 * inv, d];
  }

  /* ---------- input ---------- */
  local(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  pick(e) {
    const [sx, sy] = this.local(e);
    let best = null, bd = Infinity;
    for (const n of this.nodes.values()) {
      if (n.dying || n.appear < 0.3 || n.sx == null) continue;
      const d = Math.hypot(n.sx - sx, n.sy - sy);
      const lim = Math.max(7, n.sr + 4);
      // prefer the nearest to the camera when overlapping
      const score = d - (n.isMain ? 3 : 0) + n.sd * 0.0005;
      if (d < lim && score < bd) { bd = score; best = n; }
    }
    return best;
  }
  onPointerDown(e) {
    this.canvas.setPointerCapture && this.canvas.setPointerCapture(e.pointerId);
    const [x, y] = this.local(e);
    this.pointers.set(e.pointerId, { x, y, sx: x, sy: y, mode: e.button === 2 || e.button === 1 || e.shiftKey ? 'pan' : 'orbit' });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), dist: this.cam.dist };
    }
    this.dragMoved = false;
    this.camTarget = null;
    this.lastInteract = this.time;
  }
  onPointerMove(e) {
    const [x, y] = this.local(e);
    const p = this.pointers.get(e.pointerId);
    if (!p) { this.setHover(this.pick(e), e); return; }
    this.lastInteract = this.time;
    if (this.pointers.size === 2 && this.pinch) {
      p.x = x; p.y = y;
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      this.cam.dist = clamp(this.pinch.dist * (this.pinch.d / Math.max(10, d)), 120, 12000);
      this.dragMoved = true; this.dirty = true;
      return;
    }
    const dx = x - p.x, dy = y - p.y;
    p.x = x; p.y = y;
    if (Math.hypot(x - p.sx, y - p.sy) > 4) this.dragMoved = true;
    if (!this.dragMoved) return;
    if (p.mode === 'orbit') {
      this.cam.yaw += dx * 0.0065;
      this.cam.pitch = clamp(this.cam.pitch + dy * 0.0065, -1.35, 1.35);
    } else {
      const k = this.cam.dist / this.focal();
      const rx = this.cy, rz = -this.sy;                     // camera right in world
      const ux = -this.sp * this.sy, uy = this.cp, uz = -this.sp * this.cy; // camera up in world
      this.cam.tx -= (rx * dx + ux * dy) * k;
      this.cam.ty -= (uy * dy) * k;
      this.cam.tz -= (rz * dx + uz * dy) * k;
    }
    this.canvas.classList.add('is-panning');
    this.dirty = true;
  }
  onPointerUp(e) {
    const p = this.pointers.get(e.pointerId);
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    this.canvas.classList.remove('is-panning');
    if (p && !this.dragMoved && e.type === 'pointerup' && e.button === 0) {
      const n = this.pick(e);
      if (n && this.opts.onOpen) this.opts.onOpen(n.id, e);
    }
    setTimeout(() => { this.dragMoved = false; }, 0);
  }
  onWheel(e) {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    this.cam.dist = clamp(this.cam.dist * Math.exp(e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0013)), 120, 12000);
    this.camTarget = null;
    this.lastInteract = this.time;
    this.dirty = true;
  }
  setHover(n, e) {
    if ((n && n.id) === (this.hover && this.hover.id)) { if (n && e) this.placeTooltip(e); return; }
    this.hover = n || null;
    this.canvas.classList.toggle('is-hovering', !!n);
    this.dirty = true;
    if (!n) { this.tooltip.classList.remove('is-shown'); return; }
    const t = this.tooltip;
    t.textContent = '';
    this.el('div', 'brain-graph-tt-title', t).textContent = n.name;
    const line = (txt) => { this.el('div', 'brain-graph-tt-line', t).textContent = txt; };
    let where = REGION_NAMES[n.lobe] || '';
    if (n.zone === 'spine') where += ' · ' + this.A.vertebrae[n.vertebra].label;
    if (n.zone === 'nerve') where += ' · ' + this.A.vertebrae[n.vertebra].label + (n.side < 0 ? ' (right)' : ' (left)');
    if (n.zone === 'rib') where += ' · ' + (n.side < 0 ? 'right' : 'left') + ' rib ' + n.ribNo;
    if (n.zone === 'arm') where = (n.side < 0 ? 'Right' : 'Left') + ' arm · ' + n.bone;
    line(where);
    if (n.isMain) line('Main Note: the core of the brain');
    else if (n.zone === 'heart') line('Heart Note: the second main note' + (n.depth != null ? ` · ${n.depth} synapse${n.depth === 1 ? '' : 's'} from the Main Note` : ''));
    else if (n.zone === 'organ') line('Organ Note: one of your main notes' + (n.depth != null ? ` · ${n.depth} synapse${n.depth === 1 ? '' : 's'} from the Main Note` : ''));
    else if (n.zone === 'brain' && n.depth != null) line(`${n.depth} synapse${n.depth === 1 ? '' : 's'} from the Main Note`);
    else line('Not linked to the Main Note');
    const folder = !n.folder || n.folder === '/' ? 'vault root' : n.folder;
    line(`${n.degree} link${n.degree === 1 ? '' : 's'} · ${folder}`);
    if (n.zone === 'arm') line(n.armUse === 'opened' ? 'You opened this note lately' : 'You changed this note on ' + new Date(n.mtime).toLocaleString());
    if (n.ctime) line('Created ' + new Date(n.ctime).toLocaleDateString());
    this.el('div', 'brain-graph-tt-hint', t).textContent = 'Click to open · right-click for more';
    t.classList.add('is-shown');
    if (e) this.placeTooltip(e);
    if (e && this.opts.onHoverLink) this.opts.onHoverLink(n.id, e);
  }
  placeTooltip(e) {
    const [x, y] = this.local(e);
    const t = this.tooltip;
    const tw = t.offsetWidth || 200, th = t.offsetHeight || 80;
    let lx = x + 16, ly = y + 16;
    if (lx + tw > this.w - 8) lx = x - tw - 16;
    if (ly + th > this.h - 8) ly = y - th - 16;
    t.style.transform = `translate(${Math.max(4, lx)}px, ${Math.max(4, ly)}px)`;
  }
  runSearch(fly) {
    const q = this.search.value.trim().toLowerCase();
    this.searchHits = new Set();
    if (q) for (const n of this.nodes.values()) if (!n.dying && n.name.toLowerCase().includes(q)) this.searchHits.add(n.id);
    if (fly && this.searchHits.size) {
      const rank = (n) => (n.name.toLowerCase() === q ? 0 : n.name.toLowerCase().startsWith(q) ? 1 : 2);
      const best = [...this.searchHits].map((id) => this.nodes.get(id)).sort((a, b) => rank(a) - rank(b) || b.degree - a.degree)[0];
      this.flyTo(best.id);
    }
    this.dirty = true;
  }
  setActive(id) { if (id !== this.activeId) { this.activeId = id; this.dirty = true; } }

  /* ---------- animation ---------- */
  start() {
    if (this.raf) return;
    const loop = (ts) => { this.raf = requestAnimationFrame(loop); this.frame(ts); };
    this.raf = requestAnimationFrame(loop);
  }
  stop() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  isVisible() { return this.canvas.isConnected && this.w > 1 && this.h > 1 && this.host.offsetParent !== null; }
  frame(ts) {
    const dt = Math.min(0.05, (ts - (this.last || ts)) / 1000);
    this.last = ts;
    if (!this.isVisible()) return;
    this.resize();
    this.time += dt;
    const s = this.s;
    let moving = false;
    if (this.intro < 5) { this.intro += dt; moving = true; }
    const et = this.explodeOn ? 1 : 0;
    if (this.explode !== et) {
      const step = this.reduceMotion ? 1 : dt / 1.6;
      this.explode = et > this.explode ? Math.min(et, this.explode + step) : Math.max(et, this.explode - step);
      moving = true;
    }
    moving = this.stepNodes(dt) || moving;
    moving = this.stepCamera(dt) || moving;
    const motion = !this.reduceMotion;
    const camSweep = this.camTarget && this.camTarget.yaw != null;
    if (motion && s.autoRotate && !this.rotateOff && !camSweep && !this.pointers.size && this.time - this.lastInteract > 3.5) {
      this.cam.yaw += dt * 0.16 * s.rotateSpeed;
      moving = true;
    }
    const pulsing = s.pulses && !this.pulsesOff && motion;
    if (pulsing) this.stepPulses(dt);
    else if (this.pulses.length || this.cordPulses.length) { this.pulses = []; this.cordPulses = []; moving = true; }
    const anim = pulsing || (motion && (s.breathing || s.scanLine || (this.heartCloud && s.heartBeat !== false)));
    if (!(anim || moving || this.dirty)) return;
    this.dirty = false;
    this.draw();
  }
  stepNodes(dt) {
    let moving = false;
    const f = 1 - Math.exp(-dt * 8);
    for (const [id, n] of this.nodes) {
      if (n.dying) { n.appear -= dt * 1.6; moving = true; if (n.appear <= 0) this.nodes.delete(id); continue; }
      if (n.appear < 1) { if (this.intro >= n.delay) n.appear = Math.min(1, n.appear + dt * 2); moving = true; }
      if (n.flash > 0) { n.flash = Math.max(0, n.flash - dt * 1.8); moving = true; }
      if (n.birth) {
        const b = n.birth;
        b.t += dt / clamp(b.len / 520, 1.4, 3.2);
        moving = true;
        if (b.t >= 1) { n.birth = null; n.flash = 1; continue; }
        if (b.t <= 0) continue;
        const p = this.routeAt(b.route, easeInOut(clamp(b.t, 0, 1)), b.len);
        n.x = p[0]; n.y = p[1]; n.z = p[2];
        continue;
      }
      const k = this.explode > 0 ? this.exK(n.dl) : 0;
      const dx = n.tx + (n.ox || 0) * k - n.x, dy = n.ty + (n.oy || 0) * k - n.y, dz = n.tz + (n.oz || 0) * k - n.z;
      if (Math.abs(dx) > 0.05 || Math.abs(dy) > 0.05 || Math.abs(dz) > 0.05) { n.x += dx * f; n.y += dy * f; n.z += dz * f; moving = true; }
    }
    return moving;
  }
  routeAt(route, t, len) {
    let target = t * len;
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1], b = route[i];
      const d = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      if (target <= d || i === route.length - 1) {
        const u = d ? clamp(target / d, 0, 1) : 1;
        return [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
      }
      target -= d;
    }
    return route[route.length - 1];
  }
  stepCamera(dt) {
    if (!this.camTarget) return false;
    const t = this.camTarget, c = this.cam, sweep = t.yaw != null, f = 1 - Math.exp(-dt * (sweep ? 2.6 : 5));
    c.tx = lerp(c.tx, t.tx, f); c.ty = lerp(c.ty, t.ty, f); c.tz = lerp(c.tz, t.tz, f);
    c.dist = Math.exp(lerp(Math.log(c.dist), Math.log(t.dist), f));
    if (sweep) { c.yaw = lerp(c.yaw, t.yaw, f); c.pitch = lerp(c.pitch, t.pitch, f); }
    const angDone = !sweep || (Math.abs(c.yaw - t.yaw) < 0.003 && Math.abs(c.pitch - t.pitch) < 0.003);
    if (angDone && Math.abs(c.tx - t.tx) < 0.5 && Math.abs(c.ty - t.ty) < 0.5 && Math.abs(c.tz - t.tz) < 0.5 && Math.abs(c.dist - t.dist) < 1) {
      c.tx = t.tx; c.ty = t.ty; c.tz = t.tz; c.dist = t.dist; this.camTarget = null;
    }
    return true;
  }
  stepPulses(dt) {
    const s = this.s, E = this.edges;
    if (E.length) {
      let spawn = s.pulseRate * Math.min(26, 1.2 + E.length * 0.5) * dt;
      while (spawn > 0 && this.pulses.length < 140) {
        if (Math.random() < spawn) {
          const e = E[Math.floor(Math.random() * E.length)];
          if (e.a.appear > 0.9 && e.b.appear > 0.9) this.pulses.push({ e, t: 0, dir: Math.random() < 0.5 ? 1 : -1, v: 0.7 + Math.random() * 0.6 });
        }
        spawn -= 1;
      }
      if (this.hover && Math.random() < dt * 7) {
        const nb = [...(this.adj.get(this.hover.id) || [])];
        if (nb.length) {
          const other = nb[Math.floor(Math.random() * nb.length)];
          const e = E.find((x) => (x.a.id === this.hover.id && x.b.id === other) || (x.b.id === this.hover.id && x.a.id === other));
          if (e) this.pulses.push({ e, t: 0, dir: e.a.id === this.hover.id ? 1 : -1, v: 1.2 });
        }
      }
    }
    if (Math.random() < dt * 0.9 * s.pulseRate && this.cordPulses.length < 6) this.cordPulses.push({ s: 0, v: 260 + Math.random() * 160 });
    for (const p of this.pulses) {
      const len = Math.hypot(p.e.a.x - p.e.b.x, p.e.a.y - p.e.b.y, p.e.a.z - p.e.b.z);
      p.t += (dt * 300 * p.v) / Math.max(80, len);
      if (p.t >= 1) { (p.dir > 0 ? p.e.b : p.e.a).flash = 1; p.done = true; }
    }
    this.pulses = this.pulses.filter((p) => !p.done);
    for (const p of this.cordPulses) { p.s += dt * p.v; if (p.s > this.A.spineLength) p.done = true; }
    this.cordPulses = this.cordPulses.filter((p) => !p.done);
  }

  /* ---------- drawing ---------- */
  updateAnchors() {
    const A = this.A;
    const put = (p, o, k) => [p[0] + o[0] * k, p[1] + o[1] * k, p[2] + o[2] * k];
    const ks = this.exK(0.15);
    this.anc = {
      stemTop: put(A.stemTop, A.exStem, ks),
      cordTop: put([A.stemBottom[0], A.stemBottom[1] + 30, 0], A.spineShift(30), this.exK(A.spineDelay(30))),
    };
    if (A.heart && A.heart.archTop) {
      this.anc.archTop = put(A.heart.archTop, A.heart.off, this.exK(0.3));
      this.anc.carotidTop = put(A.heart.carotidTop, A.exStem, ks);
    }
  }
  edgeCtrl(e) {
    const a = e.a, b = e.b, C = this.A.C;
    const anc = this.anc || {};
    if (a.zone === 'heart' || b.zone === 'heart') {
      const h = a.zone === 'heart' ? a : b, o = h === a ? b : a;
      if (o.zone === 'brain' && anc.archTop) return h === a ? { c1: anc.archTop, c2: anc.carotidTop } : { c1: anc.carotidTop, c2: anc.archTop };
      return { q: [(h.x + o.x) / 2 + 40, (h.y + o.y) / 2, (h.z + o.z) / 2] };
    }
    if (a.zone === 'brain' && b.zone === 'brain') {
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, mz = (a.z + b.z) / 2;
      return { q: [mx + (C[0] - mx) * 0.3, my + (C[1] - my) * 0.3, mz * 0.7] };
    }
    if (a.zone === 'brain' || b.zone === 'brain') {
      const top = anc.stemTop || this.A.stemTop, bot = anc.cordTop || [this.A.stemBottom[0], this.A.stemBottom[1] + 30, 0];
      return a.zone === 'brain' ? { c1: top, c2: bot } : { c1: bot, c2: top };
    }
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, mz = (a.z + b.z) / 2;
    const off = Math.min(170, Math.abs(a.y - b.y) * 0.35 + 30);
    return { q: [mx - off, my, mz] };
  }
  edgePoint(e, g, t) {
    const a = e.a, b = e.b, u = 1 - t;
    if (g.q) return [u * u * a.x + 2 * u * t * g.q[0] + t * t * b.x, u * u * a.y + 2 * u * t * g.q[1] + t * t * b.y, u * u * a.z + 2 * u * t * g.q[2] + t * t * b.z];
    const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
    return [w0 * a.x + w1 * g.c1[0] + w2 * g.c2[0] + w3 * b.x, w0 * a.y + w1 * g.c1[1] + w2 * g.c2[1] + w3 * b.y, w0 * a.z + w1 * g.c1[2] + w2 * g.c2[2] + w3 * b.z];
  }
  draw() {
    const ctx = this.ctx, s = this.s, dpr = this.dpr;
    this.setupProjection();
    const motion = !this.reduceMotion;
    this.breathe = motion && s.breathing ? 0.5 + 0.5 * Math.sin(this.time * 1.2) : 0.5;
    const beating = motion && this.heartCloud && s.heartBeat !== false;
    const ph = beating ? (this.time * clamp(s.heartRate || 64, 20, 200) / 60) % 1 : 0.5;
    this.beatPh = ph;
    this.beatA = beating ? Math.exp(-(((ph - 0.03) / 0.05) ** 2)) + Math.exp(-(((ph - 1.03) / 0.05) ** 2)) : 0;
    this.beatV = beating ? Math.exp(-(((ph - 0.18) / 0.07) ** 2)) : 0;
    this.waveOn = !!beating;
    this.waveD = (((ph - 0.18) % 1) + 1) % 1 * 1400;
    this.updateAnchors();
    this.drawCloud();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    const W = this.canvas.width, H = this.canvas.height;
    const bg = ctx.createRadialGradient(W / 2, H * 0.4, 0, W / 2, H * 0.4, Math.hypot(W, H) * 0.6);
    bg.addColorStop(0, '#121212');
    bg.addColorStop(0.55, '#060606');
    bg.addColorStop(1, '#000000');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.pcan, 0, 0, W, H);
    if (s.glow > 0) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.filter = `blur(${Math.round(5 * dpr)}px)`;
      ctx.globalAlpha = clamp(0.55 * s.glow, 0, 1);
      ctx.drawImage(this.pcan, 0, 0, this.canvas.width, this.canvas.height);
      ctx.filter = `blur(${Math.round(16 * dpr)}px)`;
      ctx.globalAlpha = clamp(0.35 * s.glow, 0, 1);
      ctx.drawImage(this.pcan, 0, 0, this.canvas.width, this.canvas.height);
      ctx.filter = 'none';
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.projectNodes();
    this.drawNerves();
    this.drawEdges();
    this.drawPulses();
    this.drawNodes();
    if (s.anatomyLabels) this.drawAnatomyLabels();
    this.drawLabels();
  }
  /** The hologram: splat every cloud point into a luminance buffer, then tone-map into pixels. */
  drawCloud() {
    const s = this.s, c = this.cam, cl = this.cloud;
    const acc = this.acc, pw = this.pw, ph = this.ph, ps = this.ps;
    acc.fill(0);
    const P = cl.pos, Bv = cl.b, n = cl.n;
    const cy = this.cy, sy = this.sy, cp = this.cp, sp = this.sp;
    const f = this.f * ps, hw = pw / 2, hh = ph / 2;
    const tx = c.tx, ty = c.ty, tz = c.tz, dist = c.dist;
    const introA = clamp(this.intro / 1.6, 0, 1);
    // keep overall brightness steady as you zoom: points spread out when close, so boost them
    const zoomK = Math.pow(this.fitTarget('all', 0).dist / dist, 0.85);
    const detailK = 1 / Math.sqrt(clamp(s.detail, 0.25, 3));
    const E = this.explode;
    const energy = 1 + 0.6 * Math.sin(Math.PI * E);
    const gainBase = 0.95 * s.brightness * introA * zoomK * detailK * (0.92 + 0.16 * this.breathe) * (ps * ps < 1 ? 1 : 1 / Math.sqrt(ps)) * energy;
    const gain = gainBase * (1 - 0.4 * E);
    const gainH = gainBase * 2.2;
    const fogNear = dist - 600, fogRange = 1500;
    const scanOn = s.scanLine && !this.reduceMotion;
    const scanTop = -400, scanBot = this.A.stemBottom[1] + this.A.spineLength;
    const scanY = scanTop + ((this.time * 220) % (scanBot - scanTop + 600)) - 300;
    // a slow sweep that "builds" the hologram on open
    const buildY = this.intro < 3 ? lerp(-420, scanBot + 50, clamp(this.intro / 2.4, 0, 1)) : Infinity;
    const OF = cl.off, DLa = cl.dl, exOn = E > 0, E15 = E * 1.5;
    for (let i = 0, j = 0; i < n; i++, j += 3) {
      let px = P[j], wy = P[j + 1], pz = P[j + 2];
      if (exOn) {
        let e = E15 - DLa[i];
        if (e > 0) {
          if (e > 1) e = 1;
          const t = e - 1, k = 1 + 2.2 * t * t * t + 1.2 * t * t;
          px += OF[j] * k; wy += OF[j + 1] * k; pz += OF[j + 2] * k;
        }
      }
      if (wy > buildY) continue;
      const x = px - tx, y = wy - ty, z = pz - tz;
      const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
      const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
      const d = z2 + dist;
      if (d < 30) continue;
      const inv = f / d;
      const sx = hw + x1 * inv, syy = hh + y2 * inv;
      if (sx < 0 || syy < 0 || sx >= pw - 1 || syy >= ph - 1) continue;
      let v = Bv[i] * gain;
      // depth cue: front brighter, back dimmer
      const fog = 1.25 - (d - fogNear) / fogRange;
      v *= fog < 0.22 ? 0.22 : fog > 1.35 ? 1.35 : fog;
      if (scanOn) { const dy = wy - scanY; if (dy > -26 && dy < 26) v *= 1 + 1.6 * (1 - Math.abs(dy) / 26); }
      if (wy > buildY - 40) v *= 2.5;
      const ix = sx | 0, iy = syy | 0, fx = sx - ix, fy = syy - iy;
      const k0 = iy * pw + ix;
      acc[k0] += v * (1 - fx) * (1 - fy);
      acc[k0 + 1] += v * fx * (1 - fy);
      acc[k0 + pw] += v * (1 - fx) * fy;
      acc[k0 + pw + 1] += v * fx * fy;
    }
    // the heart and its vessels: coloured, beating, with a pulse wave running along the arteries
    const hcl = this.heartCloud;
    let hx0 = pw, hx1 = -1, hy0 = ph, hy1 = -1;
    if (hcl) {
      const HP = hcl.pos, HB = hcl.b, HCH = hcl.ch, HOF = hcl.off, HDL = hcl.dl, HAM = hcl.amp, HPD = hcl.pd, hn = hcl.n;
      const hc = this.A.heart.C, hcx = hc[0], hcy = hc[1], hcz = hc[2];
      const bv = this.beatV, ba = this.beatA, waveD = this.waveD, waveOn = this.waveOn;
      const accH = this.accH, accV = this.accV;
      for (let i = 0, j = 0; i < hn; i++, j += 3) {
        let px = HP[j], py = HP[j + 1], pz = HP[j + 2];
        let v = HB[i] * gainH;
        const am = HAM[i];
        if (am !== 0) {
          const sc = am > 0 ? 1 - 0.075 * bv * am : 1 - 0.1 * ba;
          px = hcx + (px - hcx) * sc; py = hcy + (py - hcy) * sc; pz = hcz + (pz - hcz) * sc;
          v *= am > 0 ? 1 + 0.7 * bv * am : 1 + 0.5 * ba;
        }
        if (waveOn) { const pd = HPD[i]; if (pd >= 0) { const d = (pd - waveD) * 0.022; if (d > -3 && d < 3) v *= 1 + 2.6 * Math.exp(-d * d); } }
        if (exOn) {
          let e = E15 - HDL[i];
          if (e > 0) {
            if (e > 1) e = 1;
            const t = e - 1, k = 1 + 2.2 * t * t * t + 1.2 * t * t;
            px += HOF[j] * k; py += HOF[j + 1] * k; pz += HOF[j + 2] * k;
          }
        }
        if (py > buildY) continue;
        const x = px - tx, y = py - ty, z = pz - tz;
        const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
        const y2 = y * cp - z1 * sp, z2 = y * sp + z1 * cp;
        const d = z2 + dist;
        if (d < 30) continue;
        const inv = f / d;
        const sx = hw + x1 * inv, syy = hh + y2 * inv;
        if (sx < 0 || syy < 0 || sx >= pw - 1 || syy >= ph - 1) continue;
        const fog = 1.25 - (d - fogNear) / fogRange;
        v *= fog < 0.3 ? 0.3 : fog > 1.35 ? 1.35 : fog;
        const ix = sx | 0, iy = syy | 0, fx = sx - ix, fy = syy - iy;
        const k0 = iy * pw + ix;
        const buf = HCH[i] ? accV : accH;
        buf[k0] += v * (1 - fx) * (1 - fy);
        buf[k0 + 1] += v * fx * (1 - fy);
        buf[k0 + pw] += v * (1 - fx) * fy;
        buf[k0 + pw + 1] += v * fx * fy;
        if (ix < hx0) hx0 = ix;
        if (ix + 1 > hx1) hx1 = ix + 1;
        if (iy < hy0) hy0 = iy;
        if (iy + 1 > hy1) hy1 = iy + 1;
      }
    }
    // cord pulses: bright packets travelling down the cord
    for (const p of this.cordPulses) {
      const q = this.A.spineAt(p.s);
      const [sx, sy2] = this.project(q.x, q.y, 0);
      const X = sx * ps, Y = sy2 * ps;
      const ix = X | 0, iy = Y | 0;
      if (ix < 2 || iy < 2 || ix >= pw - 2 || iy >= ph - 2) continue;
      for (let oy = -2; oy <= 2; oy++) for (let ox = -2; ox <= 2; ox++) acc[(iy + oy) * pw + ix + ox] += 1.5 / (1 + ox * ox + oy * oy);
    }
    const lut = this.lut, u32 = this.u32, N = pw * ph;
    for (let i = 0; i < N; i++) {
      const L = acc[i];
      let k = (L * 170.5) | 0; // 1023 / 6
      if (k > 1023) k = 1023;
      u32[i] = lut[k];
    }
    // add the coloured heart layer on top (only over the heart's bounding box), clearing it as we go
    if (hx1 >= hx0) {
      const accH = this.accH, accV = this.accV, lutH = this.lutH, lutV = this.lutV;
      for (let y = hy0; y <= hy1; y++) {
        let i = y * pw + hx0;
        for (let x = hx0; x <= hx1; x++, i++) {
          const h = accH[i], vv = accV[i];
          if (h === 0 && vv === 0) continue;
          const c = u32[i];
          let r = c & 255, g = (c >>> 8) & 255, b = (c >>> 16) & 255;
          if (h > 0) {
            let k = (h * 170.5) | 0; if (k > 1023) k = 1023;
            const q = lutH[k]; r += q & 255; g += (q >>> 8) & 255; b += (q >>> 16) & 255;
            accH[i] = 0;
          }
          if (vv > 0) {
            let k = (vv * 170.5) | 0; if (k > 1023) k = 1023;
            const q = lutV[k]; r += q & 255; g += (q >>> 8) & 255; b += (q >>> 16) & 255;
            accV[i] = 0;
          }
          u32[i] = ((255 << 24) | ((b > 255 ? 255 : b) << 16) | ((g > 255 ? 255 : g) << 8) | (r > 255 ? 255 : r)) >>> 0;
        }
      }
    }
    this.pctx.putImageData(this.img, 0, 0);
  }
  projectNodes() {
    const list = [];
    for (const n of this.nodes.values()) {
      if (n.appear <= 0) { n.sx = null; continue; }
      const [sx, sy, d] = this.project(n.x, n.y, n.z);
      n.sx = sx; n.sy = sy; n.sd = d;
      n.sr = Math.max(1.2, (n.r * this.f) / Math.max(d, 1)) * (1 + 0.3 * this.explode);
      list.push(n);
    }
    list.sort((a, b) => b.sd - a.sd);
    this.drawList = list;
  }
  depthAlpha(d) { return clamp(1.25 - (d - (this.cam.dist - 600)) / 1500, 0.25, 1); }
  drawNerves() {
    // nerves that carry overflow notes, drawn as fine lines from the cord
    const used = new Map();
    for (const n of this.nodes.values()) {
      if (n.dying || n.zone !== 'nerve') continue;
      const k = n.vertebra + ':' + n.side;
      if (!used.has(k) || used.get(k).slot < n.slot) used.set(k, n);
    }
    if (!used.size) return;
    const ctx = this.ctx;
    ctx.lineWidth = 1;
    ctx.strokeStyle = rgbaStr(this.tint, 0.28);
    ctx.beginPath();
    for (const n of used.values()) {
      const v = this.A.vertebrae[n.vertebra];
      const sh = this.vShift(v);
      const a = this.project(v.x + sh[0], v.y + sh[1], sh[2]);
      const b = this.project(n.x, n.y, n.z);
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
    }
    ctx.stroke();
  }
  vShift(v) {
    const k = this.exK(this.A.spineDelay(v.s));
    if (!k) return [0, 0, 0];
    const s = this.A.spineShift(v.s);
    return [s[0] * k, s[1] * k, s[2] * k];
  }
  focusSet() {
    if (!this.hover) return null;
    const set = new Set([this.hover.id]);
    for (const n of this.adj.get(this.hover.id) || []) set.add(n);
    return set;
  }
  drawEdges() {
    const ctx = this.ctx;
    const focus = this.focusSet();
    const appearA = clamp((this.intro - 1.2) / 1.2, 0, 1);
    if (appearA <= 0) return;
    const normal = new Path2D(), hi = new Path2D(), heartP = new Path2D();
    const SEG = 12;
    for (const e of this.edges) {
      if (e.a.appear <= 0.05 || e.b.appear <= 0.05 || e.a.birth || e.b.birth) continue;
      const g = this.edgeCtrl(e);
      const isHi = focus && (e.a.id === this.hover.id || e.b.id === this.hover.id);
      const p = isHi ? hi : (e.a.zone === 'heart' || e.b.zone === 'heart') ? heartP : normal;
      for (let i = 0; i <= SEG; i++) {
        const w = this.edgePoint(e, g, i / SEG);
        const q = this.project(w[0], w[1], w[2]);
        if (i === 0) p.moveTo(q[0], q[1]); else p.lineTo(q[0], q[1]);
      }
    }
    const dens = clamp(90 / Math.max(1, this.edges.length), 0.4, 1);
    ctx.lineCap = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = `rgba(0,0,0,${(focus ? 0.15 : 0.45) * appearA})`;
    ctx.stroke(normal);
    ctx.lineWidth = 1.1;
    ctx.strokeStyle = rgbaStr(this.tint, (focus ? 0.1 : 0.5) * dens * appearA);
    ctx.stroke(normal);
    ctx.lineWidth = 3; ctx.strokeStyle = `rgba(0,0,0,${(focus ? 0.15 : 0.45) * appearA})`; ctx.stroke(heartP);
    ctx.lineWidth = 1.4; ctx.strokeStyle = rgbaStr(this.heartRGB, (focus ? 0.15 : 0.75) * appearA); ctx.stroke(heartP);
    if (focus) {
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineWidth = 4; ctx.strokeStyle = rgbaStr(this.tint, 0.12 * appearA); ctx.stroke(hi);
      ctx.globalCompositeOperation = 'source-over';
      ctx.lineWidth = 3.5; ctx.strokeStyle = `rgba(0,0,0,${0.6 * appearA})`; ctx.stroke(hi);
      ctx.lineWidth = 1.6; ctx.strokeStyle = rgbaStr(this.tint, 0.95 * appearA); ctx.stroke(hi);
    }
  }
  drawPulses() {
    if (!this.pulses.length) return;
    const ctx = this.ctx, sprW = this.sprite(), sprH = this.sprite(this.heartRGB);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const p of this.pulses) {
      const spr = p.e.a.zone === 'heart' || p.e.b.zone === 'heart' ? sprH : sprW;
      const g = this.edgeCtrl(p.e);
      const t = p.dir > 0 ? p.t : 1 - p.t;
      const w = this.edgePoint(p.e, g, t);
      const [sx, sy, d] = this.project(w[0], w[1], w[2]);
      const R = clamp((11 * this.f) / d, 4, 14);
      const fade = Math.sin(Math.PI * clamp(p.t, 0, 1)) * this.depthAlpha(d);
      ctx.globalAlpha = 0.9 * fade;
      ctx.drawImage(spr, sx - R, sy - R, R * 2, R * 2);
      const t2 = p.dir > 0 ? Math.max(0, p.t - 0.06) : Math.min(1, 1 - p.t + 0.06);
      const w2 = this.edgePoint(p.e, g, t2);
      const q2 = this.project(w2[0], w2[1], w2[2]);
      ctx.globalAlpha = 0.4 * fade;
      ctx.drawImage(spr, q2[0] - R * 0.7, q2[1] - R * 0.7, R * 1.4, R * 1.4);
    }
    ctx.restore();
  }
  drawNodes() {
    const ctx = this.ctx, tint = this.tint, spr = this.sprite();
    const focus = this.focusSet();
    const motion = !this.reduceMotion && this.s.breathing;
    for (const n of this.drawList) {
      const dim = focus && !focus.has(n.id) && !this.searchHits.has(n.id) ? 0.25 : 1;
      const da = this.depthAlpha(n.sd);
      const a = clamp(n.appear, 0, 1) * dim * da;
      const grow = n.dying ? n.appear : easeOutBack(clamp(n.appear, 0, 1));
      const pulse = motion ? 1 + 0.07 * Math.sin(this.time * 2.1 + n.phase) : 1;
      const r = Math.max(0.5, n.sr * grow * pulse);
      // dark backing so a white note stands out against the white hologram
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = a * 0.75;
      const big = n.isMain || n.zone === 'heart' ? 7 : n.zone === 'organ' ? 5.5 : 3.4;
      ctx.drawImage(this.shadowSprite(), n.sx - r * big, n.sy - r * big, r * big * 2, r * big * 2);
      if (n.isMain) { this.drawMain(n, r, a); continue; }
      if (n.zone === 'heart') { this.drawHeartNote(n, r, a); continue; }
      if (n.zone === 'organ') { this.drawOrganNote(n, r, a); continue; }
      ctx.globalCompositeOperation = 'lighter';
      const G = r * (3.6 + n.flash * 2.4);
      ctx.globalAlpha = a * (0.55 + n.flash * 0.45);
      ctx.drawImage(spr, n.sx - G, n.sy - G, G * 2, G * 2);
      if (n.birth && n.birth.t > 0) {
        for (let i = 1; i <= 7; i++) {
          const tt = clamp(n.birth.t - i * 0.014, 0, 1);
          const q = this.routeAt(n.birth.route, easeInOut(tt), n.birth.len);
          const [bx, by] = this.project(q[0], q[1], q[2]);
          const R = r * (2.4 - i * 0.28);
          ctx.globalAlpha = 0.5 * (1 - i / 8);
          ctx.drawImage(spr, bx - R, by - R, R * 2, R * 2);
        }
      }
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = a;
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, r, 0, TAU);
      const g = ctx.createRadialGradient(n.sx - r * 0.35, n.sy - r * 0.35, r * 0.05, n.sx, n.sy, r);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.5, rgbaStr(tint, 0.85));
      g.addColorStop(1, rgbaStr([150, 150, 150], 0.55));
      ctx.fillStyle = g;
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.stroke();
      // spine notes get a small ring so they read as "lit" vertebrae
      if (n.zone !== 'brain') {
        ctx.beginPath(); ctx.arc(n.sx, n.sy, r * 1.9, 0, TAU);
        ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.stroke();
      }
      const ring = (extra, alpha, dash, w) => {
        ctx.save();
        ctx.beginPath();
        ctx.arc(n.sx, n.sy, r + extra, 0, TAU);
        if (dash) { ctx.setLineDash(dash); ctx.lineDashOffset = -this.time * 12; }
        ctx.lineWidth = w; ctx.strokeStyle = `rgba(255,255,255,${alpha})`; ctx.globalAlpha = a;
        ctx.stroke();
        ctx.restore();
      };
      if (n.id === this.activeId) ring(6, 0.9, [4, 4], 1.3);
      if (this.hover && this.hover.id === n.id) ring(3, 1, null, 2);
      if (this.searchHits.has(n.id)) ring(7 + 3 * Math.sin(this.time * 4), 0.9, null, 1.5);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  drawHeartNote(n, r, a) {
    const ctx = this.ctx, H = this.heartRGB, t = this.time;
    const light = H.map((c) => Math.round(lerp(c, 255, 0.55)));
    const beat = this.beatV;
    r *= 1 + 0.12 * beat;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const spr = this.sprite(H);
    const G = r * (5 + beat * 3 + n.flash * 2);
    ctx.globalAlpha = a * 0.85;
    ctx.drawImage(spr, n.sx - G, n.sy - G, G * 2, G * 2);
    // a ring that ripples out on every beat
    if (this.waveOn) {
      const q = (((this.beatPh - 0.18) % 1) + 1) % 1;
      ctx.globalCompositeOperation = 'source-over';
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, r * (1.4 + q * 4.5), 0, TAU);
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = rgbaStr(light, 0.8 * (1 - q) * a);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.setLineDash([5, 4]);
    ctx.lineDashOffset = -t * 18;
    ctx.beginPath();
    ctx.arc(n.sx, n.sy, r * 2.1, 0, TAU);
    ctx.lineWidth = 1.2;
    ctx.strokeStyle = rgbaStr(light, 0.7 * a);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = a;
    ctx.beginPath();
    ctx.arc(n.sx, n.sy, r, 0, TAU);
    const g = ctx.createRadialGradient(n.sx - r * 0.3, n.sy - r * 0.3, r * 0.05, n.sx, n.sy, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.45, rgbaStr(light, 1));
    g.addColorStop(1, rgbaStr(H, 0.95));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    if (n.id === this.activeId || (this.hover && this.hover.id === n.id)) {
      ctx.beginPath(); ctx.arc(n.sx, n.sy, r + 4, 0, TAU);
      ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    }
    ctx.restore();
  }
  drawOrganNote(n, r, a) {
    const ctx = this.ctx, t = this.time;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const spr = this.sprite(), G = r * (4.6 + this.breathe + n.flash * 2);
    ctx.globalAlpha = a * 0.7;
    ctx.drawImage(spr, n.sx - G, n.sy - G, G * 2, G * 2);
    ctx.globalCompositeOperation = 'source-over';
    // two counter-rotating dashed rings mark an organ note
    for (const [m, speed] of [[1.9, 14], [2.6, -9]]) {
      ctx.setLineDash([3, 5]);
      ctx.lineDashOffset = t * speed;
      ctx.beginPath();
      ctx.arc(n.sx, n.sy, r * m, 0, TAU);
      ctx.lineWidth = 1.1;
      ctx.strokeStyle = `rgba(255,255,255,${0.6 * a})`;
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = a;
    ctx.beginPath();
    ctx.arc(n.sx, n.sy, r, 0, TAU);
    const g = ctx.createRadialGradient(n.sx - r * 0.3, n.sy - r * 0.3, r * 0.05, n.sx, n.sy, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.55, rgbaStr(this.tint, 0.95));
    g.addColorStop(1, 'rgba(160,160,160,0.8)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    if (n.id === this.activeId || (this.hover && this.hover.id === n.id)) {
      ctx.beginPath(); ctx.arc(n.sx, n.sy, r + 4, 0, TAU);
      ctx.lineWidth = 2; ctx.strokeStyle = '#ffffff'; ctx.stroke();
    }
    ctx.restore();
  }
  drawMain(n, r, a) {
    const ctx = this.ctx, t = this.time, spr = this.sprite();
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const G = r * (6.5 + this.breathe * 1.5 + n.flash * 2);
    ctx.globalAlpha = a * 0.8;
    ctx.drawImage(spr, n.sx - G, n.sy - G, G * 2, G * 2);
    ctx.globalAlpha = a * 0.9;
    ctx.drawImage(spr, n.sx - r * 2.6, n.sy - r * 2.6, r * 5.2, r * 5.2);
    // three orbit rings in 3D around the core
    const R3 = n.r;
    const rings = [[1.9, 0.5, 0.3], [2.5, -0.35, 1.2], [3.2, 0.22, 2.1]];
    ctx.globalCompositeOperation = 'source-over';
    for (const [m, sp, tilt] of rings) {
      ctx.beginPath();
      const rot = t * sp;
      for (let i = 0; i <= 64; i++) {
        const ang = (i / 64) * TAU;
        let x = Math.cos(ang) * R3 * m, y = Math.sin(ang) * R3 * m, z = 0;
        // tilt ring around x, then spin around y
        const y1 = y * Math.cos(tilt), z1 = y * Math.sin(tilt);
        const x2 = x * Math.cos(rot) + z1 * Math.sin(rot), z2 = -x * Math.sin(rot) + z1 * Math.cos(rot);
        const q = this.project(n.x + x2, n.y + y1, n.z + z2);
        if (i === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]);
      }
      ctx.setLineDash([6, 5]);
      ctx.lineDashOffset = -t * 20 * sp;
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = `rgba(255,255,255,${0.6 * a})`;
      ctx.stroke();
    }
    ctx.setLineDash([]);
    // dendrites
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * TAU + t * 0.1;
      const L1 = r * 1.2, L2 = r * (2.2 + 0.4 * Math.sin(t * 1.7 + i * 1.3));
      ctx.moveTo(n.sx + Math.cos(ang) * L1, n.sy + Math.sin(ang) * L1);
      ctx.quadraticCurveTo(n.sx + Math.cos(ang + 0.2) * (L1 + L2) / 2, n.sy + Math.sin(ang + 0.2) * (L1 + L2) / 2, n.sx + Math.cos(ang + 0.12) * L2, n.sy + Math.sin(ang + 0.12) * L2);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = `rgba(255,255,255,${0.55 * a})`;
    ctx.stroke();
    // nucleus
    ctx.globalAlpha = a;
    ctx.beginPath();
    ctx.arc(n.sx, n.sy, r, 0, TAU);
    const g = ctx.createRadialGradient(n.sx - r * 0.3, n.sy - r * 0.3, r * 0.05, n.sx, n.sy, r);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.6, rgbaStr(this.tint, 0.95));
    g.addColorStop(1, 'rgba(170,170,170,0.8)');
    ctx.fillStyle = g;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    if (n.id === this.activeId) {
      ctx.beginPath(); ctx.arc(n.sx, n.sy, r * 3.8, 0, TAU);
      ctx.setLineDash([4, 4]); ctx.lineDashOffset = -t * 12;
      ctx.strokeStyle = 'rgba(255,255,255,0.8)'; ctx.stroke();
    }
    ctx.restore();
  }
  drawAnatomyLabels() {
    const ctx = this.ctx, A = this.A;
    const introA = clamp((this.intro - 2) / 1, 0, 1);
    if (introA <= 0) return;
    const k = this.f / this.cam.dist;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const sp = (str) => str.split('').join(String.fromCharCode(8202));
    const kl = this.exK(0.05), kc = this.exK(0.12), ks = this.exK(0.15);
    const lo = (l) => { const o = A.lobeOffset(l, 0); return [o[0] * kl, o[1] * kl, 0]; };
    const items = [
      ['FRONTAL', -300, -150, 0, lo('frontal')], ['PARIETAL', 190, -270, 0, lo('parietal')], ['TEMPORAL', -20, 130, 0, lo('temporal')],
      ['OCCIPITAL', 410, -40, 0, lo('occipital')], ['CEREBELLUM', 340, 270, 0, mul3(A.exCerebellum, kc)], ['BRAINSTEM', 120, 250, 0, mul3(A.exStem, ks)],
    ];
    if (this.heartCloud) { const H = A.heart; items.push(['HEART', H.C[0] - 190, H.C[1] + 50, H.C[2], mul3(H.off, this.exK(0.3))]); }
    const co = this.cloudOpts || {};
    if (co.organs && A.organs) for (const O of A.organs) if (O.label) items.push([O.label[0], O.label[1], O.label[2], O.label[3], mul3(O.off, this.exK(O.dl))]);
    if (co.ribs && A.ribs) {
      const rib = A.ribs.find((r) => r.k === 8 && r.side > 0), p = rib.bone[Math.round(rib.bone.length * 0.55)];
      items.push(['RIBS', p[0] - 30, p[1] + 20, p[2] + 40, mul3(rib.off(p), this.exK(rib.dl))]);
    }
    if (co.legs && A.legs) {
      const L = A.legs.find((l) => l.side > 0), hip = L.parts[0], tib = L.parts[3];
      items.push(['PELVIS', L.A[0] - 130, L.A[1] - 90, 290, mul3(hip.off, this.exK(hip.dl))]);
      items.push(['LEGS', L.K[0] - 70, L.K[1] + 120, 230, mul3(tib.off, this.exK(tib.dl))]);
    }
    if (co.arms && A.arms) {
      const notes = this.s.armNotes !== false;
      for (const arm of A.arms) items.push([notes ? (arm.side < 0 ? 'RIGHT ARM · OPENED' : 'LEFT ARM · CHANGED') : 'ARM', arm.label[0], arm.label[1], arm.label[2], mul3(add3([0, arm.shY, 0], mul3(arm.out, 440)), this.exK(arm.dl0 + 0.1))]);
    }
    for (const [t, x, y, z, o] of items) {
      const [sx, sy, d] = this.project(x + o[0], y + o[1], z + o[2]);
      const small = !['FRONTAL', 'PARIETAL', 'TEMPORAL', 'OCCIPITAL'].includes(t);
      const size = clamp((26 * this.f) / d, 8, 22) * (small ? 0.7 : 1);
      ctx.font = `600 ${size}px var(--font-interface, system-ui), system-ui, sans-serif`;
      ctx.fillStyle = t === 'HEART' ? rgbaStr(this.heartRGB.map((c) => Math.round(lerp(c, 255, 0.3))), 0.75 * introA) : `rgba(255,255,255,${(small ? 0.3 : 0.2) * introA})`;
      ctx.fillText(sp(t), sx, sy);
    }
    const regions = { cervical: 'CERVICAL', thoracic: 'THORACIC', lumbar: 'LUMBAR', sacral: 'SACRAL' };
    const seen = new Set();
    for (const v of A.vertebrae) {
      if (this.s.vertebraLabels && k > 0.42 && v.region !== 'coccyx') {
        const off = 8 + v.bodyW / 2, vs = this.vShift(v);
        const [sx, sy, d] = this.project(v.x + v.q.ax * off + vs[0], v.y + v.q.ay * off + vs[1], v.bodyW * 0.7);
        const a = clamp((k - 0.42) / 0.25, 0, 1) * this.depthAlpha(d) * 0.85 * introA;
        if (a > 0.02) {
          ctx.font = `600 ${clamp((10 * this.f) / d, 8, 13)}px var(--font-monospace, ui-monospace), monospace`;
          ctx.fillStyle = `rgba(255,255,255,${a})`;
          ctx.fillText(v.label, sx, sy);
        }
      }
      if (!seen.has(v.region) && regions[v.region]) {
        seen.add(v.region);
        const vs = this.vShift(v);
        const [sx, sy] = this.project(v.x + vs[0], v.y - v.len / 2 + vs[1], 0);
        ctx.textAlign = 'right';
        ctx.font = `600 ${clamp(11 * k * 1.6, 8, 12)}px system-ui, sans-serif`;
        ctx.fillStyle = `rgba(255,255,255,${0.42 * introA})`;
        ctx.fillText(regions[v.region], sx - 90 * k - 20, sy);
        ctx.textAlign = 'center';
      }
    }
    ctx.restore();
  }
  drawLabels() {
    const ctx = this.ctx;
    const mode = this.labelsOverride || this.s.labels;
    const focus = this.focusSet();
    const cands = [];
    for (const n of this.drawList || []) {
      if (n.dying || n.appear < 0.6) continue;
      const important = n.isMain || n.zone === 'heart' || n.zone === 'organ' || (focus && focus.has(n.id)) || this.searchHits.has(n.id) || n.id === this.activeId;
      let show = important;
      if (!show) {
        if (mode === 'always') show = true;
        else if (mode === 'smart') show = !focus && (n.sr >= 6 || this.nodes.size < 40 || (this.explode > 0.5 && this.nodes.size < 400));
      }
      if (!show) continue;
      const pri = (n.isMain ? 1e7 : 0) + (n.zone === 'heart' ? 8e6 : 0) + (n.zone === 'organ' ? 7e6 : 0) + (this.hover && this.hover.id === n.id ? 5e6 : 0) + (focus && focus.has(n.id) ? 1e6 : 0) + (this.searchHits.has(n.id) ? 5e5 : 0) - n.sd + n.degree * 20;
      cands.push([pri, n]);
    }
    cands.sort((a, b) => b[0] - a[0]);
    const placed = [];
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineJoin = 'round';
    for (const [, n] of cands) {
      if (n.sx < -100 || n.sx > this.w + 100 || n.sy < -40 || n.sy > this.h + 40) continue;
      const isHeart = n.zone === 'heart', isOrgan = n.zone === 'organ';
      const big = n.isMain || isHeart || isOrgan;
      const fs = big ? 15 : clamp(10 + n.sr * 0.3, 11, 14);
      ctx.font = `${big ? 700 : 500} ${fs}px var(--font-interface, system-ui), system-ui, sans-serif`;
      const base = n.name.length > 42 ? n.name.slice(0, 40) + '…' : n.name;
      const text = isHeart ? '\u2665 ' + base : base;
      const w = ctx.measureText(text).width;
      const y = n.sy + n.sr * (n.isMain ? 3.4 : isHeart || isOrgan ? 2.6 : 1.2) + 5;
      const rect = [n.sx - w / 2 - 3, y - 2, n.sx + w / 2 + 3, y + fs + 2];
      const forced = n.isMain || isHeart || isOrgan || (this.hover && this.hover.id === n.id);
      if (!forced && placed.some((r) => !(rect[2] < r[0] || rect[0] > r[2] || rect[3] < r[1] || rect[1] > r[3]))) continue;
      placed.push(rect);
      const dim = focus && !focus.has(n.id) ? 0.35 : 1;
      ctx.globalAlpha = dim * clamp((n.appear - 0.6) / 0.4, 0, 1) * (0.45 + 0.55 * this.depthAlpha(n.sd));
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = 'rgba(0,0,0,0.85)';
      ctx.strokeText(text, n.sx, y);
      ctx.fillStyle = isHeart ? rgbaStr(this.heartRGB.map((c) => Math.round(lerp(c, 255, 0.55))), 1) : big ? '#ffffff' : 'rgba(235,235,235,1)';
      ctx.fillText(text, n.sx, y);
    }
    ctx.globalAlpha = 1;
  }
}

/* ------------------------------------------------------------------ Obsidian view */

class BrainView extends obsidian.ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.navigation = false;
  }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return this.plugin.displayName(); }
  getIcon() { return 'brain'; }
  async onOpen() {
    const host = this.contentEl;
    host.empty();
    host.addClass('brain-graph-view');
    this.renderer = new HoloRenderer(host, {
      getSettings: () => this.plugin.settings,
      setIcon: (el, name) => obsidian.setIcon(el, name),
      onOpen: (id, evt) => this.openNote(id, evt),
      onContext: (id, evt) => this.showMenu(id, evt),
      onHoverLink: (id, evt) => {
        this.app.workspace.trigger('hover-link', { event: evt, source: VIEW_TYPE, hoverParent: this, targetEl: this.renderer.canvas, linktext: id });
      },
      onAction: (name) => {
        if (name === 'set-main') this.plugin.setMainFromActive();
        if (name === 'settings') this.plugin.openSettings();
      },
    });
    const af = this.app.workspace.getActiveFile();
    if (af) this.renderer.setActive(af.path);
    this.refresh();
    if (!this.plugin.linksReady()) setTimeout(() => this.refresh(), 1800);
  }
  async onClose() {
    if (this.renderer) this.renderer.destroy();
    this.renderer = null;
  }
  refresh() { if (this.renderer) this.renderer.setData(this.plugin.collectGraph()); }
  applySettings() {
    this.updateTitle();
    if (!this.renderer) return;
    this.renderer.applySettings();
    this.refresh();
  }
  updateTitle() {
    const nm = this.plugin.displayName();
    if (this.titleEl) this.titleEl.setText(nm);
    if (this.leaf && typeof this.leaf.updateHeader === 'function') this.leaf.updateHeader();
  }
  async openNote(id, evt) {
    const file = this.app.vault.getAbstractFileByPath(id);
    if (!(file instanceof obsidian.TFile)) return;
    const newTab = this.plugin.settings.openInNewTab || (evt && (evt.metaKey || evt.ctrlKey));
    let leaf = null;
    if (!newTab) {
      const md = this.app.workspace.getLeavesOfType('markdown');
      const recent = this.app.workspace.getMostRecentLeaf();
      leaf = recent && recent !== this.leaf && md.includes(recent) ? recent : md[0] || null;
    }
    if (!leaf) leaf = this.app.workspace.getLeaf('tab');
    await leaf.openFile(file);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }
  showMenu(id, evt) {
    const file = this.app.vault.getAbstractFileByPath(id);
    if (!(file instanceof obsidian.TFile)) return;
    const menu = new obsidian.Menu();
    menu.addItem((i) => i.setTitle('Open note').setIcon('file-text').onClick(() => this.openNote(id)));
    menu.addItem((i) => i.setTitle('Open in new tab').setIcon('file-plus').onClick(() => this.openNote(id, { metaKey: true })));
    menu.addSeparator();
    if (id !== this.renderer.mainId) menu.addItem((i) => i.setTitle('Make this the Main Note').setIcon('star').onClick(() => this.plugin.setMainNote(id)));
    else menu.addItem((i) => i.setTitle('This is the Main Note').setIcon('star').setDisabled(true));
    if (this.plugin.settings.showHeart !== false) {
      if (id === this.renderer.heartId) menu.addItem((i) => i.setTitle('This note is in the heart').setIcon('heart').setDisabled(true));
      else if (id !== this.renderer.mainId) menu.addItem((i) => i.setTitle('Put this note in the heart').setIcon('heart').onClick(() => this.plugin.setHeartNote(id)));
    }
    menu.addItem((i) => i.setTitle('Focus in brain').setIcon('crosshair').onClick(() => this.renderer.flyTo(id)));
    this.app.workspace.trigger('file-menu', menu, file, 'brain-graph', this.leaf);
    menu.showAtMouseEvent(evt);
  }
}

/* ------------------------------------------------------------------ settings tab */

class BrainSettingTab extends obsidian.PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    const { containerEl } = this;
    const p = this.plugin, s = p.settings;
    containerEl.empty();
    const save = async () => { await p.saveSettings(); };
    const heading = (t) => new obsidian.Setting(containerEl).setName(t).setHeading();
    const slider = (name, desc, key, min, max, step) => new obsidian.Setting(containerEl).setName(name).setDesc(desc || '')
      .addSlider((sl) => sl.setLimits(min, max, step).setValue(s[key]).setDynamicTooltip().onChange(async (v) => { s[key] = v; await save(); }));
    const toggle = (name, desc, key, redraw) => new obsidian.Setting(containerEl).setName(name).setDesc(desc || '')
      .addToggle((t) => t.setValue(s[key]).onChange(async (v) => { s[key] = v; await save(); if (redraw) this.display(); }));

    heading('Name');
    new obsidian.Setting(containerEl)
      .setName('Name')
      .setDesc('What this plugin is called on its tab, the status-bar button and the tooltips. Leave empty for "' + DEFAULT_NAME + '". (The name in the Community plugins list and before each command in Cmd+P stays "' + DEFAULT_NAME + '".)')
      .addText((t) => t.setPlaceholder(DEFAULT_NAME).setValue(s.displayName).onChange(async (v) => { s.displayName = v; await save(); }));

    heading('Main Note');
    new obsidian.Setting(containerEl)
      .setName('Main Note')
      .setDesc('The note at the core of the brain. Leave empty to pick automatically: a note with "brain: main" in its frontmatter, then a note named "Main Note", then Home / Index / README, then the most linked note. You can also right-click any note in the brain.')
      .addText((t) => {
        t.setPlaceholder('Automatic (currently: ' + (p.resolveMainPath() || 'none') + ')')
          .setValue(s.mainNote)
          .onChange(async (v) => { s.mainNote = v.trim(); await save(); });
        const listId = 'brain-graph-notes-list';
        let dl = containerEl.querySelector('#' + listId);
        if (!dl) { dl = containerEl.createEl('datalist'); dl.id = listId; }
        for (const f of this.app.vault.getMarkdownFiles().slice(0, 3000)) dl.createEl('option', { value: f.path });
        t.inputEl.setAttribute('list', listId);
        t.inputEl.addClass('brain-graph-note-input');
      });

    heading('Heart');
    toggle('Show the heart', 'A coloured, beating heart in front of the spine that holds your second main note, with the aorta running down the spine and arteries up to the brain.', 'showHeart', true);
    if (s.showHeart !== false) {
      new obsidian.Setting(containerEl)
        .setName('Heart Note')
        .setDesc('The note inside the heart. Leave empty to pick automatically: a note with "brain: heart" in its frontmatter, otherwise the note (after the Main Note) linked to the most smaller notes. You can also right-click any note and choose "Put this note in the heart".')
        .addText((t) => {
          const cur = p.collectGraph().heartId;
          t.setPlaceholder('Automatic (currently: ' + (cur ? cur.replace(/\.md$/, '') : 'none') + ')')
            .setValue(s.heartNote)
            .onChange(async (v) => { s.heartNote = v.trim(); await save(); });
          t.inputEl.setAttribute('list', 'brain-graph-notes-list');
          t.inputEl.addClass('brain-graph-note-input');
        });
      const color = (name, desc, key) => {
        const st = new obsidian.Setting(containerEl).setName(name).setDesc(desc || '');
        if (typeof st.addColorPicker === 'function') st.addColorPicker((c) => c.setValue(s[key]).onChange(async (v) => { s[key] = v; await save(); }));
        else st.addText((t) => t.setValue(s[key]).onChange(async (v) => { s[key] = v.trim(); await save(); }));
      };
      color('Heart colour', 'The heart, the aorta and the arteries.', 'heartColor');
      color('Vein colour', 'The venae cavae and the pulmonary arteries.', 'veinColor');
      toggle('Heartbeat', 'The heart beats and a pulse runs along the arteries.', 'heartBeat');
      slider('Heart rate (beats per minute)', '', 'heartRate', 30, 140, 1);
    }

    heading('Body');
    toggle('Rib cage', '12 pairs of ribs and the sternum. Once all 26 vertebrae have a note, new spine notes fill the ribs (68 spots), then the nerves.', 'showRibs');
    toggle('Organs', 'Lungs, liver, stomach, kidneys and intestines, in white like the brain.', 'showOrgans', true);
    if (s.showOrgans !== false) {
      const cur = p.collectGraph().organIds;
      const list = ORGANS.filter(([k]) => cur.has(k)).map(([k, nm]) => nm + ': ' + cur.get(k).replace(/\.md$/, '').split('/').pop()).join(' · ');
      toggle('Organs hold notes', 'After the Main Note and the heart, your most important notes (each linked to at least 2 smaller notes) go into the lungs, liver, stomach, kidneys and intestines, in that order. To choose, put "brain: liver" (or lungs, left lung, stomach, kidneys, intestines) in a note\'s frontmatter.' + (list ? ' Now: ' + list + '.' : ''), 'organNotes');
    }
    toggle('Arms', 'Collarbones, shoulder blades, arm bones and hands.', 'showArms', true);
    if (s.showArms !== false) {
      toggle('Arms hold notes', 'Right arm: the notes you opened lately. Left arm: the notes you changed lately. The newest sit in the hand, then the wrist, forearm and upper arm.', 'armNotes', true);
      if (s.armNotes !== false) slider('Notes on each arm', 'How many recent notes each arm holds (up to 28).', 'armCount', 1, 28, 1);
    }
    toggle('Pelvis and legs', 'Hip bones, thigh bones, kneecaps, shin bones and feet.', 'showLegs');
    toggle('Nervous system', 'Nerves to the heart, lungs and stomach, along the ribs, and down the arms and legs.', 'showNerves');

    heading('Spine');
    new obsidian.Setting(containerEl).setName('What goes down the spine').setDesc('Everything else fills the brain.')
      .addDropdown((d) => d.addOptions({ disconnected: 'Notes not linked to the Main Note', newest: 'The newest notes', folder: 'Notes in chosen folders', none: 'Nothing (all notes in the brain)' })
        .setValue(s.spineMode).onChange(async (v) => { s.spineMode = v; await save(); this.display(); }));
    if (s.spineMode === 'newest') slider('How many newest notes', '', 'spineNewestCount', 1, 60, 1);
    if (s.spineMode === 'folder') {
      new obsidian.Setting(containerEl).setName('Spine folders').setDesc('Comma-separated folder paths, e.g. Daily, Journal/2026')
        .addText((t) => t.setValue(s.spineFolders).onChange(async (v) => { s.spineFolders = v; await save(); }));
    }
    new obsidian.Setting(containerEl).setName('Spine order').setDesc('Top (C1) to bottom. With "created", each new note lights the next vertebra down, so the spine grows as you write.')
      .addDropdown((d) => d.addOptions({ created: 'Date created', modified: 'Date modified', name: 'Name' }).setValue(s.spineOrder).onChange(async (v) => { s.spineOrder = v; await save(); }));

    heading('Hologram');
    new obsidian.Setting(containerEl).setName('Colour').addDropdown((d) => d.addOptions({ white: 'White / grey', silver: 'Cool silver', blue: 'Blue', green: 'Night-vision green', amber: 'Amber', accent: 'My Obsidian accent colour' })
      .setValue(s.tint).onChange(async (v) => { s.tint = v; await save(); }));
    slider('Detail', 'How many points make up the hologram (about 358,000 at 1 with every body part on). Lower it if the view feels slow.', 'detail', 0.3, 2.5, 0.1);
    slider('Brightness', '', 'brightness', 0.3, 2.5, 0.05);
    slider('Glow', '', 'glow', 0, 2, 0.05);
    toggle('Auto-rotate', 'Slowly turns the brain when you are not touching it.', 'autoRotate');
    slider('Rotation speed', '', 'rotateSpeed', 0.1, 3, 0.1);
    toggle('Scan line', 'A bright band that sweeps down the hologram.', 'scanLine');
    new obsidian.Setting(containerEl).setName('Note labels').addDropdown((d) => d.addOptions({ smart: 'Smart (by zoom and importance)', always: 'Always', hover: 'Only on hover' })
      .setValue(s.labels).onChange(async (v) => { s.labels = v; await save(); }));
    slider('Note size', '', 'nodeScale', 0.5, 2.5, 0.1);
    toggle('Region names', 'FRONTAL, PARIETAL… and CERVICAL, THORACIC… labels.', 'anatomyLabels');
    toggle('Vertebra labels', 'C1–C7, T1–T12, L1–L5 when zoomed in.', 'vertebraLabels');
    new obsidian.Setting(containerEl).setName('Starting view').addDropdown((d) => d.addOptions({ all: 'Brain and spine', brain: 'Brain only' })
      .setValue(s.initialFit).onChange(async (v) => { s.initialFit = v; await save(); }));

    heading('Motion');
    toggle('Synapse pulses', 'Signals travel along links and down the spinal cord.', 'pulses');
    slider('Pulse rate', '', 'pulseRate', 0.1, 3, 0.1);
    toggle('Breathing glow', '', 'breathing');
    toggle('Birth animation', 'New notes travel up the spinal cord to their place.', 'birthAnimation');
    const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    toggle('Follow the system "Reduce motion" setting', reduced
      ? 'Your system currently asks for reduced motion, so rotation, pulses, scan line and birth animations are off while this is on. Turn this off to animate anyway.'
      : 'When your system asks for reduced motion, rotation, pulses, scan line and birth animations are switched off.', 'respectReducedMotion');

    heading('Notes');
    new obsidian.Setting(containerEl).setName('Hide folders').setDesc('Comma-separated folder paths to leave out, e.g. Templates, Attachments')
      .addText((t) => t.setValue(s.excludeFolders).onChange(async (v) => { s.excludeFolders = v; await save(); }));
    toggle('Always open notes in a new tab', 'Otherwise, Cmd/Ctrl-click opens in a new tab.', 'openInNewTab');
  }
}

/* ------------------------------------------------------------------ plugin */

class CerebraPlugin extends obsidian.Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    this.registerView(VIEW_TYPE, (leaf) => new BrainView(leaf, this));
    if (this.registerHoverLinkSource) this.registerHoverLinkSource(VIEW_TYPE, { display: this.displayName(), defaultMod: true });
    this.ribbonEl = this.addRibbonIcon('brain', 'Open ' + this.displayName(), () => this.activateView());
    const sb = this.addStatusBarItem();
    sb.addClass('brain-graph-statusbar');
    sb.setAttribute('data-tooltip-position', 'top');
    obsidian.setIcon(sb.createSpan({ cls: 'brain-graph-statusbar-icon' }), 'brain');
    this.statusEl = sb;
    this.statusText = sb.createSpan();
    this.updateNameUI();
    this.registerDomEvent(sb, 'click', () => this.activateView());
    this.app.workspace.onLayoutReady(async () => {
      if (this.settings.openedOnce) return;
      this.settings.openedOnce = true;
      await this.saveData(this.settings);
      await this.activateView();
    });
    this.addCommand({ id: 'open', name: 'Open the 3D brain', callback: () => this.activateView() });
    this.addCommand({ id: 'open-sidebar', name: 'Open the 3D brain in the right sidebar', callback: () => this.activateView('right') });
    this.addCommand({
      id: 'set-main', name: 'Make the current note the Main Note',
      checkCallback: (checking) => { const f = this.app.workspace.getActiveFile(); if (!f || f.extension !== 'md') return false; if (!checking) this.setMainNote(f.path); return true; },
    });
    this.addCommand({
      id: 'set-heart', name: 'Put the current note in the heart',
      checkCallback: (checking) => { const f = this.app.workspace.getActiveFile(); if (!f || f.extension !== 'md') return false; if (!checking) this.setHeartNote(f.path); return true; },
    });
    this.addCommand({
      id: 'spread-out', name: 'Spread out / bring back together (exploded view)',
      callback: async () => { const v = await this.activateView(); if (v && v.renderer) v.renderer.toggleExplode(); },
    });
    this.addCommand({
      id: 'reveal', name: 'Show the current note in the brain',
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        if (!f) return false;
        if (!checking) this.activateView().then((v) => v && v.renderer && v.renderer.flyTo(f.path));
        return true;
      },
    });
    this.addSettingTab(new BrainSettingTab(this.app, this));
    const refresh = obsidian.debounce(() => this.refreshViews(), 450, true);
    this.registerEvent(this.app.vault.on('create', refresh));
    this.registerEvent(this.app.vault.on('delete', refresh));
    this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
      if (this.settings.mainNote && this.settings.mainNote === oldPath) { this.settings.mainNote = file.path; this.saveData(this.settings); }
      if (this.settings.heartNote && this.settings.heartNote === oldPath) { this.settings.heartNote = file.path; this.saveData(this.settings); }
      refresh();
    }));
    this.registerEvent(this.app.metadataCache.on('resolved', refresh));
    this.registerEvent(this.app.metadataCache.on('changed', refresh));
    this.registerEvent(this.app.workspace.on('file-open', (file) => {
      for (const v of this.views()) v.renderer && v.renderer.setActive(file ? file.path : null);
      if (this.settings.showArms !== false && this.settings.armNotes !== false) refresh(); // the right arm holds recently opened notes
    }));
    this.registerEvent(this.app.workspace.on('css-change', () => { if (this.settings.tint === 'accent') this.applyToViews(); }));
  }
  views() { return this.app.workspace.getLeavesOfType(VIEW_TYPE).map((l) => l.view).filter((v) => v instanceof BrainView); }
  refreshViews() { for (const v of this.views()) v.refresh(); }
  applyToViews() { for (const v of this.views()) v.applySettings(); }
  async saveSettings() { await this.saveData(this.settings); this.updateNameUI(); this.applyToViews(); }
  displayName() { return ((this.settings && this.settings.displayName) || '').trim() || DEFAULT_NAME; }
  updateNameUI() {
    const nm = this.displayName();
    if (this.statusText) this.statusText.setText(nm);
    if (this.statusEl) this.statusEl.setAttribute('aria-label', 'Open ' + nm);
    if (this.ribbonEl) this.ribbonEl.setAttribute('aria-label', 'Open ' + nm);
  }
  async activateView(where) {
    const ws = this.app.workspace;
    let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      leaf = where === 'right' ? ws.getRightLeaf(false) : ws.getLeaf('tab');
      await leaf.setViewState({ type: VIEW_TYPE, active: true });
    }
    await ws.revealLeaf(leaf);
    return leaf.view;
  }
  openSettings() {
    const st = this.app.setting;
    if (st && st.open) { st.open(); if (st.openTabById) st.openTabById(this.manifest.id); }
  }
  async setMainNote(path) {
    this.settings.mainNote = path;
    await this.saveSettings();
    new obsidian.Notice('Main Note: ' + path.split('/').pop().replace(/\.md$/, ''));
  }
  async setHeartNote(path) {
    if (this.collectGraph().mainId === path) { new obsidian.Notice('That note is the Main Note. Pick another note for the heart.'); return; }
    this.settings.heartNote = path;
    this.settings.showHeart = true;
    await this.saveSettings();
    new obsidian.Notice('\u2665 Heart Note: ' + path.split('/').pop().replace(/\.md$/, ''));
  }
  resolveHeartPath(nodes, adj, mainId) {
    if (this.settings.showHeart === false) return null;
    const ok = (id) => id && id !== mainId && nodes.has(id);
    const s = this.settings.heartNote;
    if (s) {
      for (const id of [s, s + '.md']) if (ok(id)) return id;
      for (const [id, info] of nodes) if (info.name === s && ok(id)) return id;
    }
    for (const id of nodes.keys()) {
      if (!ok(id)) continue;
      const f = this.app.vault.getAbstractFileByPath(id);
      const fm = f && (this.app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (fm && (String(fm.brain).toLowerCase() === 'heart' || fm['brain-heart'] === true)) return id;
    }
    return pickHeart(nodes, adj, mainId);
  }
  resolveOrganPaths(nodes, adj, mainId, heartId) {
    const s = this.settings;
    if (s.showOrgans === false || s.organNotes === false) return new Map();
    const fixed = new Map();
    for (const id of nodes.keys()) {
      if (id === mainId || id === heartId) continue;
      const f = this.app.vault.getAbstractFileByPath(id);
      const fm = f && (this.app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (!fm || fm.brain == null) continue;
      let key = ORGAN_ALIASES[String(fm.brain).toLowerCase().trim()];
      if (!key) continue;
      if (fixed.has(key) && key === 'lungR') key = 'lungL';
      if (fixed.has(key) && key === 'kidneyR') key = 'kidneyL';
      if (!fixed.has(key)) fixed.set(key, id);
    }
    return pickOrgans(nodes, adj, mainId, heartId, fixed);
  }
  setMainFromActive() {
    const f = this.app.workspace.getActiveFile();
    if (!f || f.extension !== 'md') { new obsidian.Notice('Open a note first, then press the star.'); return; }
    this.setMainNote(f.path);
  }
  linksReady() {
    const n = this.app.vault.getMarkdownFiles().length;
    return Object.keys(this.app.metadataCache.resolvedLinks || {}).length >= n * 0.9;
  }
  excluded() {
    return (this.settings.excludeFolders || '').split(',').map((t) => t.trim().replace(/^\/+|\/+$/g, '')).filter(Boolean);
  }
  resolveMainPath(nodes, adj) {
    const ex = this.excluded();
    const pool = this.app.vault.getMarkdownFiles().filter((f) => !ex.some((p) => f.path === p || f.path.startsWith(p + '/')));
    const s = this.settings.mainNote;
    if (s) {
      const direct = pool.find((f) => f.path === s) || pool.find((f) => f.path === s + '.md') || pool.find((f) => f.basename === s);
      if (direct) return direct.path;
    }
    for (const f of pool) {
      const fm = (this.app.metadataCache.getFileCache(f) || {}).frontmatter;
      if (fm && (String(fm.brain).toLowerCase() === 'main' || fm['brain-main'] === true)) return f.path;
    }
    for (const nm of ['main note', 'home', 'index', 'readme', 'start here']) {
      const f = pool.find((x) => x.basename.toLowerCase() === nm);
      if (f) return f.path;
    }
    if (adj) {
      let best = null, bd = -1;
      for (const id of nodes.keys()) { const d = (adj.get(id) || new Set()).size; if (d > bd) { bd = d; best = id; } }
      return best;
    }
    return pool[0] ? pool[0].path : null;
  }
  collectGraph() {
    const ex = this.excluded();
    const files = this.app.vault.getMarkdownFiles().filter((f) => !ex.some((p) => f.path === p || f.path.startsWith(p + '/')));
    const nodes = new Map();
    for (const f of files) nodes.set(f.path, { id: f.path, name: f.basename, folder: f.parent ? f.parent.path : '/', ctime: f.stat.ctime, mtime: f.stat.mtime });
    const adj = new Map();
    for (const id of nodes.keys()) adj.set(id, new Set());
    const rl = this.app.metadataCache.resolvedLinks || {};
    for (const src in rl) {
      if (!nodes.has(src)) continue;
      for (const dst in rl[src]) {
        if (dst === src || !nodes.has(dst)) continue;
        adj.get(src).add(dst);
        adj.get(dst).add(src);
      }
    }
    const mainId = this.resolveMainPath(nodes, adj);
    const heartId = this.resolveHeartPath(nodes, adj, mainId);
    const organIds = this.resolveOrganPaths(nodes, adj, mainId, heartId);
    const s = this.settings;
    let armIds = null;
    if (s.showArms !== false && s.armNotes !== false) {
      const recent = typeof this.app.workspace.getLastOpenFiles === 'function' ? this.app.workspace.getLastOpenFiles() : [];
      armIds = pickArms(nodes, recent, [mainId, heartId, ...organIds.values()], clamp(Math.round(s.armCount || 8), 1, 28));
    }
    return { nodes, adj, mainId, heartId, organIds, armIds };
  }
}

module.exports = CerebraPlugin;
module.exports.default = CerebraPlugin;
module.exports.BrainRenderer = HoloRenderer;
module.exports.HoloRenderer = HoloRenderer;
module.exports.Anatomy3D = Anatomy3D;
module.exports.computeLayout3D = computeLayout3D;
module.exports.pickHeart = pickHeart;
module.exports.pickOrgans = pickOrgans;
module.exports.pickArms = pickArms;
module.exports.DEFAULT_SETTINGS = DEFAULT_SETTINGS;
