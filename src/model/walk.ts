// Question 3: walking network of the block (both sidewalks of every street, crossings at junctions with
// the mean signal wait, Lev Avraham) plus passages drawn by the user. Shortest walking times between
// building entrances, bus stops and destinations, before and after.
import type { Pt } from '../engine/geom';
import { mkPoly, offset, cut, distToPoly, segIntersect, polysIntersect, at, type Poly } from '../engine/geom';
import type { Block, Seg } from './block';
import { sidewalk, isInner, isArm, segName, innerStrips, toLocal, strips, stripOffsets } from './block';

export const WALK = 1.3; // m/s
export interface PNode { id: number; p: Pt; gate?: boolean }
export interface PEdge { id: number; a: number; b: number; poly: Poly; sec: number; kind: 'sidewalk' | 'crossing' | 'corner' | 'passage' | 'lev' | 'door' | 'garden' | 'promenade'; street?: string; passage?: number }
export interface Graph { nodes: PNode[]; edges: PEdge[]; adj: PEdge[][] }
export interface Passage { pts: Pt[] }
export interface Anchor { e: number; s: number; p: Pt }

const signalWait = (C = 90, g = 40) => ((C - g) ** 2) / (2 * C); // mean wait for a random arrival

function addNode(G: Graph, p: Pt, gate = false): number { G.nodes.push({ id: G.nodes.length, p, gate }); G.adj.push([]); return G.nodes.length - 1; }
function addEdge(G: Graph, a: number, b: number, pts: Pt[], kind: PEdge['kind'], extra = 0, more: Partial<PEdge> = {}): PEdge {
  const poly = mkPoly(pts);
  const e: PEdge = { id: G.edges.length, a, b, poly, sec: poly.len / WALK + extra, kind, ...more };
  G.edges.push(e); G.adj[a].push(e); G.adj[b].push(e);
  return e;
}

/** What changes the walking network beyond the config: segments closed to cars (pedestrian plazas). */
export interface WalkOpts { ped?: Set<string> }

function walkHalf(B: Block, seg: Seg, pedOnly: (s: Seg) => boolean): { off: number; carriage: number } {
  if (isArm(seg)) { const r = seg.arm!.row; return { off: r / 2 - 2, carriage: r - 8 }; }
  if (pedOnly(seg)) return { off: 0, carriage: 0 };
  if (isInner(seg)) { const c = seg.inner!, sw = innerStrips(c.row, c.minWalk ?? 1.8, c.dir)[0].width; return { off: c.row / 2 - sw / 2, carriage: c.row - 2 * sw }; }
  const c = B.cfg.streets[seg.street], s = B.today[seg.street];
  const sw = sidewalk(c, s);
  return { off: c.row / 2 - sw / 2, carriage: c.row - 2 * sw };
}

/** Lateral offset of a boulevard's promenade (the widest median strip), or null for streets without one. */
export function promenadeOffset(B: Block, seg: Seg): number | null {
  if (isArm(seg) || isInner(seg)) return null;
  const c = B.cfg.streets[seg.street];
  if (!c || c.median < 4) return null;
  const ss = strips(c, B.today[seg.street]), offs = stripOffsets(ss);
  let best = -1;
  ss.forEach((x, i) => { if (x.kind === 'median' && (best < 0 || x.width > ss[best].width + 0.01)) best = i; });
  return best >= 0 ? offs[best] : null;
}

/** Base walking graph (without passages): sidewalks, crossings, boulevard promenades and garden paths. */
export function baseGraph(B: Block, opts: WalkOpts = {}): Graph {
  const pedOnly = (seg: Seg) => (isInner(seg) && seg.inner!.dir === 'none') || !!opts.ped?.has(seg.id);
  const G: Graph = { nodes: [], edges: [], adj: [] };
  // arms of every junction, CCW
  const ends = new Map<string, { seg: Seg; atA: boolean; ang: number }[]>();
  for (const seg of B.segs) for (const atA of [true, false]) {
    const n = atA ? seg.a : seg.b;
    const p = B.nodes.get(n)!;
    const q = atA ? seg.poly.pts[Math.min(1, seg.poly.pts.length - 1)] : seg.poly.pts[seg.poly.pts.length - 2];
    if (!ends.has(n)) ends.set(n, []);
    ends.get(n)!.push({ seg, atA, ang: Math.atan2(q[1] - p[1], q[0] - p[0]) });
  }
  // setbacks: clear the crossing streets
  const setback = (n: string, seg: Seg) => {
    if (B.gates.has(n)) return 0;
    const others = ends.get(n)!.filter((x) => x.seg !== seg).map((x) => walkHalf(B, x.seg, pedOnly).carriage / 2);
    return Math.min(14, Math.max(4, Math.max(0, ...others) + 2));
  };
  // sidewalk lines: left/right of each segment (a->b), trimmed at both ends; a promenade in a boulevard's median
  const sideEnd = new Map<string, number>(); // `${seg}:${side}:${a|b}` -> node
  for (const seg of B.segs) {
    const { off } = walkHalf(B, seg, pedOnly);
    const sides: ('L' | 'R' | 'C')[] = pedOnly(seg) ? ['C'] : ['L', 'R'];
    for (const side of sides) {
      const base = mkPoly(offset(seg.poly.pts, side === 'L' ? off : side === 'R' ? -off : 0));
      const pts = cut(base, setback(seg.a, seg), base.len - setback(seg.b, seg));
      const na = addNode(G, pts[0], B.gates.has(seg.a)), nb = addNode(G, pts[pts.length - 1], B.gates.has(seg.b));
      sideEnd.set(`${seg.id}:${side}:a`, na); sideEnd.set(`${seg.id}:${side}:b`, nb);
      addEdge(G, na, nb, pts, pedOnly(seg) ? 'lev' : 'sidewalk', 0, { street: segName(B, seg) });
    }
    const mo = pedOnly(seg) ? null : promenadeOffset(B, seg);
    if (mo !== null) {
      const base = mkPoly(offset(seg.poly.pts, mo));
      const pts = cut(base, setback(seg.a, seg), base.len - setback(seg.b, seg));
      const na = addNode(G, pts[0], B.gates.has(seg.a)), nb = addNode(G, pts[pts.length - 1], B.gates.has(seg.b));
      sideEnd.set(`${seg.id}:M:a`, na); sideEnd.set(`${seg.id}:M:b`, nb);
      addEdge(G, na, nb, pts, 'promenade', 0, { street: segName(B, seg) });
    }
  }
  // corners and crossings
  for (const [n, arms] of ends) {
    if (B.gates.has(n) || arms.length < 2) continue;
    arms.sort((x, y) => x.ang - y.ang);
    const signal = !!B.cfg.corners[n], wait = signal ? signalWait() : 2;
    // outward left of an arm = segment-left if the junction is the segment's a end
    const endOf = (x: { seg: Seg; atA: boolean }, outward: 'left' | 'right') => {
      if (pedOnly(x.seg)) return sideEnd.get(`${x.seg.id}:C:${x.atA ? 'a' : 'b'}`)!;
      const side = (outward === 'left') === x.atA ? 'L' : 'R';
      return sideEnd.get(`${x.seg.id}:${side}:${x.atA ? 'a' : 'b'}`)!;
    };
    const medOf = (x: { seg: Seg; atA: boolean }) => sideEnd.get(`${x.seg.id}:M:${x.atA ? 'a' : 'b'}`);
    for (let i = 0; i < arms.length; i++) {
      const A = arms[i], Bm = arms[(i + 1) % arms.length];
      const p = endOf(A, 'left'), q = endOf(Bm, 'right');
      if (p !== q) addEdge(G, p, q, [G.nodes[p].p, G.nodes[q].p], 'corner');
      // crossing over arm A (from its right to its left side); over a boulevard it stops at the promenade
      if (!pedOnly(A.seg)) {
        const r = endOf(A, 'right'), l = endOf(A, 'left'), m = medOf(A);
        if (m === undefined) addEdge(G, r, l, [G.nodes[r].p, G.nodes[l].p], 'crossing', wait);
        else {
          addEdge(G, r, m, [G.nodes[r].p, G.nodes[m].p], 'crossing', wait / 2);
          addEdge(G, m, l, [G.nodes[m].p, G.nodes[l].p], 'crossing', wait / 2);
        }
      }
    }
    // a promenade continues across the junction to the same boulevard's next promenade
    const meds = arms.filter((x) => medOf(x) !== undefined);
    for (let i = 0; i < meds.length; i++) for (let j = i + 1; j < meds.length; j++) {
      if (meds[i].seg.street !== meds[j].seg.street) continue;
      const a = medOf(meds[i])!, b = medOf(meds[j])!;
      addEdge(G, a, b, [G.nodes[a].p, G.nodes[b].p], 'crossing', wait);
    }
  }
  addGardenPaths(B, G);
  return G;
}

// ---------------- paths through the gardens ----------------
/** Garden paths: from OSM footways when the block has them (blocks/<id>/paths.json), else generated:
 * each garden entrance (a point of the garden's edge next to a sidewalk) to a hub in the middle and to the
 * other entrances it can see in a straight line inside the garden. */
export function gardenPaths(B: Block): Pt[][] {
  const cached = gpCache.get(B);
  if (cached) return cached;
  let out: Pt[][];
  const fw = B.footways;
  if (fw && fw.ways.length) out = fw.ways.map((w) => w.map((i) => fw.nodes[i]));
  else out = generatedPaths(B);
  gpCache.set(B, out);
  return out;
}
const gpCache = new WeakMap<Block, Pt[][]>();

function generatedPaths(B: Block): Pt[][] {
  const out: Pt[][] = [];
  // sidewalk lines (without the gardens) to find where the garden meets the street
  const lines: Poly[] = [];
  for (const seg of B.segs) {
    if (isArm(seg)) continue;
    const ss = isInner(seg) ? innerStrips(seg.inner!.row, seg.inner!.minWalk ?? 1.8, seg.inner!.dir) : strips(B.cfg.streets[seg.street], B.today[seg.street]);
    const half = ss.reduce((a, x) => a + x.width, 0) / 2;
    lines.push(mkPoly(offset(seg.poly.pts, half)), mkPoly(offset(seg.poly.pts, -half)));
  }
  // buildings: no generated path may cross one
  const blds = B.raw.background.buildings.map((f) => { const o: Pt[] = []; for (let i = 0; i < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; });
  const bb = blds.map((b) => [Math.min(...b.map((q) => q[0])), Math.min(...b.map((q) => q[1])), Math.max(...b.map((q) => q[0])), Math.max(...b.map((q) => q[1]))]);
  const clear = (a: Pt, b: Pt) => {
    const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
    for (let i = 0; i < blds.length; i++) {
      const q = bb[i];
      if (q[2] < x0 || q[0] > x1 || q[3] < y0 || q[1] > y1) continue;
      const ring = [...blds[i], blds[i][0]];
      if (polysIntersect([a, b], ring) || inside(blds[i], (a[0] + b[0]) / 2, (a[1] + b[1]) / 2)) return false;
    }
    return true;
  };
  for (const poly of gardenPolys(B)) {
    if (poly.length < 3) continue;
    // entrances: edge points within 6 m of a street edge, at least 18 m apart
    const ring: Pt[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let s = 0; s < L; s += 4) ring.push([a[0] + ((b[0] - a[0]) * s) / L, a[1] + ((b[1] - a[1]) * s) / L]);
    }
    // entrances: edge points close to a street (a garden set back behind a forecourt is reached from its nearest street)
    const nearest = ring.map((p) => { let best = { d: Infinity, q: p }; for (const l of lines) { const r = distToPoly(l, p[0], p[1]); if (r.d < best.d) { const q = at(l, r.s); best = { d: r.d, q: [q.x, q.y] }; } } return best; });
    const dMin = Math.min(...nearest.map((x) => x.d));
    if (dMin > 40) continue;
    const thresh = Math.max(6, dMin + 6);
    const gates: Pt[] = [];
    ring.forEach((p, i) => {
      if (nearest[i].d >= thresh || !gates.every((g) => Math.hypot(g[0] - p[0], g[1] - p[1]) > 18)) return;
      if (nearest[i].d > 4 && !clear(nearest[i].q, p)) return; // a way in only where no building stands in between
      gates.push(p);
      if (nearest[i].d > 4) out.push([nearest[i].q, p]); // the way in from the street
    });
    if (!gates.length) continue;
    // nudge entrances 1.5 m inside so the paths run on the green
    const c = centroid(poly);
    const inPts = gates.map((g) => { const d = Math.hypot(c[0] - g[0], c[1] - g[1]) || 1; return [g[0] + ((c[0] - g[0]) / d) * 1.5, g[1] + ((c[1] - g[1]) / d) * 1.5] as Pt; });
    const insideLine = (a: Pt, b: Pt) => { const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2)); for (let k = 1; k < n; k++) { const t = k / n; if (!inside(poly, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)) return false; } return true; };
    const hub = inside(poly, c[0], c[1]) ? c : null;
    const used = new Set<string>();
    inPts.forEach((g, i) => {
      out.push([gates[i], g]); // the entrance
      if (hub && insideLine(g, hub) && clear(g, hub)) out.push([g, hub]);
    });
    // direct links between entrances that see each other, the shortest first, at most 2 per entrance
    const deg = inPts.map(() => 0);
    const pairs: [number, number, number][] = [];
    for (let i = 0; i < inPts.length; i++) for (let j = i + 1; j < inPts.length; j++) pairs.push([i, j, Math.hypot(inPts[i][0] - inPts[j][0], inPts[i][1] - inPts[j][1])]);
    pairs.sort((a, b) => a[2] - b[2]);
    for (const [i, j] of pairs) {
      if (deg[i] >= 2 || deg[j] >= 2 || used.has(`${i}:${j}`) || !insideLine(inPts[i], inPts[j]) || !clear(inPts[i], inPts[j])) continue;
      out.push([inPts[i], inPts[j]]); deg[i]++; deg[j]++; used.add(`${i}:${j}`);
    }
  }
  return out;
}
function centroid(p: Pt[]): Pt { let x = 0, y = 0; for (const q of p) { x += q[0]; y += q[1]; } return [x / p.length, y / p.length]; }

/** Add the garden paths to the graph: shared points become nodes, loose ends join the nearest sidewalk. */
function addGardenPaths(B: Block, G: Graph) {
  const paths = gardenPaths(B);
  if (!paths.length) return;
  const key = (p: Pt) => `${Math.round(p[0] * 2)}:${Math.round(p[1] * 2)}`;
  const nodeAt = new Map<string, number>(), deg = new Map<string, number>();
  for (const w of paths) for (const p of [w[0], w[w.length - 1]]) deg.set(key(p), (deg.get(key(p)) ?? 0) + 1);
  const node = (p: Pt) => { const k = key(p); let n = nodeAt.get(k); if (n === undefined) { n = addNode(G, p); nodeAt.set(k, n); } return n; };
  const loose: number[] = [];
  for (const w of paths) {
    if (w.length < 2) continue;
    const a = node(w[0]), b = node(w[w.length - 1]);
    if (a === b) continue;
    addEdge(G, a, b, w, 'garden');
    for (const [p, n] of [[w[0], a], [w[w.length - 1], b]] as [Pt, number][]) if (deg.get(key(p)) === 1 && !loose.includes(n)) loose.push(n);
  }
  for (const n of loose) {
    const p = G.nodes[n].p, s = snap(G, p, ['sidewalk', 'lev']);
    if (!s || Math.hypot(s.p[0] - p[0], s.p[1] - p[1]) > 10) continue;
    const m = split(G, s.e, s.s);
    if (m !== n) addEdge(G, m, n, [G.nodes[m].p, p], 'garden');
  }
}

/** Snap a point to the nearest sidewalk-like edge. */
export function snap(G: Graph, p: Pt, kinds: PEdge['kind'][] = ['sidewalk', 'lev', 'passage']): Anchor | null {
  let best: Anchor | null = null, bd = Infinity;
  for (const e of G.edges) {
    if (!kinds.includes(e.kind)) continue;
    const r = distToPoly(e.poly, p[0], p[1]);
    if (r.d < bd) { bd = r.d; const q = e.poly; best = { e: e.id, s: r.s, p: pointAt(q, r.s) }; }
  }
  return best;
}
function pointAt(q: Poly, s: number): Pt {
  for (let i = 1; i < q.pts.length; i++) if (q.cum[i] >= s || i === q.pts.length - 1) {
    const t = (s - q.cum[i - 1]) / Math.max(1e-9, q.cum[i] - q.cum[i - 1]);
    return [q.pts[i - 1][0] + (q.pts[i][0] - q.pts[i - 1][0]) * t, q.pts[i - 1][1] + (q.pts[i][1] - q.pts[i - 1][1]) * t];
  }
  return q.pts[q.pts.length - 1];
}

/** Insert a node at arc length s on edge e (splitting it); returns the node id. */
function split(G: Graph, eid: number, s: number): number {
  const e = G.edges[eid];
  if (s < 0.5) return e.a;
  if (s > e.poly.len - 0.5) return e.b;
  const m = addNode(G, pointAt(e.poly, s));
  const p1 = cut(e.poly, 0, s), p2 = cut(e.poly, s, e.poly.len);
  const frac = s / e.poly.len, extra = e.sec - e.poly.len / WALK;
  // replace e by two edges (keep ids stable for e: becomes first half)
  G.adj[e.b] = G.adj[e.b].filter((x) => x !== e);
  const oldB = e.b;
  e.b = m; e.poly = mkPoly(p1); e.sec = e.poly.len / WALK + extra * frac;
  G.adj[m].push(e);
  addEdge(G, m, oldB, p2, e.kind, extra * (1 - frac), { street: e.street, passage: e.passage });
  return m;
}

export interface WalkGraph { G: Graph; passages: { pts: Pt[]; len: number; ok: boolean }[] }

export function withPassages(B: Block, base: Graph, passages: Passage[]): WalkGraph {
  const G: Graph = { nodes: base.nodes.map((n) => ({ ...n })), edges: base.edges.map((e) => ({ ...e })), adj: [] };
  G.adj = G.nodes.map(() => []);
  for (const e of G.edges) { G.adj[e.a].push(e); G.adj[e.b].push(e); }
  const out: WalkGraph['passages'] = [];
  passages.forEach((ps, k) => {
    if (ps.pts.length < 2) return;
    const a = snap(G, ps.pts[0]), b = snap(G, ps.pts[ps.pts.length - 1]);
    if (!a || !b) { out.push({ pts: ps.pts, len: 0, ok: false }); return; }
    const na = split(G, a.e, a.s);
    const b2 = snap(G, ps.pts[ps.pts.length - 1])!; // re-snap after the first split
    const nb = split(G, b2.e, b2.s);
    const pts: Pt[] = [G.nodes[na].p, ...ps.pts.slice(1, -1), G.nodes[nb].p];
    addEdge(G, na, nb, pts, 'passage', 0, { passage: k });
    const len = mkPoly(pts).len;
    out.push({ pts, len, ok: true });
  });
  return { G, passages: out };
}

export function inside(poly: Pt[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
// ---------------- shortest times ----------------
export function allPairs(G: Graph): Float64Array {
  const N = G.nodes.length, D = new Float64Array(N * N).fill(Infinity);
  for (let i = 0; i < N; i++) D[i * N + i] = 0;
  for (const e of G.edges) { const k1 = e.a * N + e.b, k2 = e.b * N + e.a; if (e.sec < D[k1]) { D[k1] = e.sec; D[k2] = e.sec; } }
  for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) {
    const dik = D[i * N + k];
    if (dik === Infinity) continue;
    const row = i * N, krow = k * N;
    for (let j = 0; j < N; j++) { const v = dik + D[krow + j]; if (v < D[row + j]) D[row + j] = v; }
  }
  return D;
}

export function anchorTime(G: Graph, D: Float64Array, x: Anchor, y: Anchor): number {
  const N = G.nodes.length;
  const ex = G.edges[x.e], ey = G.edges[y.e];
  if (x.e === y.e) return Math.abs(x.s - y.s) / WALK;
  const fx = x.s / ex.poly.len, fy = y.s / ey.poly.len;
  const ox: [number, number][] = [[ex.a, ex.sec * fx], [ex.b, ex.sec * (1 - fx)]];
  const oy: [number, number][] = [[ey.a, ey.sec * fy], [ey.b, ey.sec * (1 - fy)]];
  let best = Infinity;
  for (const [a, ca] of ox) for (const [b, cb] of oy) best = Math.min(best, ca + D[a * N + b] + cb);
  return best;
}

/** Map an anchor on the base graph to the graph with passages (edges were split). */
export function reanchor(G: Graph, p: Pt): Anchor { return snap(G, p, ['sidewalk', 'lev'])!; }

export interface Door { p: Pt; street: string }
export function doors(B: Block, G: Graph): Door[] {
  const out: Door[] = [];
  for (const f of B.raw.background.buildings) {
    let cx = 0, cy = 0;
    const n = f.length / 2;
    for (let i = 0; i < f.length; i += 2) { cx += f[i]; cy += f[i + 1]; }
    cx /= n; cy /= n;
    if (!inside(B.boundary, cx, cy)) continue;
    const a = snap(G, [cx, cy], ['sidewalk', 'lev']);
    if (a) out.push({ p: a.p, street: G.edges[a.e].street ?? '' });
  }
  return out;
}

export interface WalkResult {
  toGarden: number;     // mean minutes from a home in the block to the nearest garden gate
  toBus: number;        // mean minutes from a home to the nearest bus stop
  cross: number;        // mean minutes between points on different surrounding streets
  gainers: number;      // homes that save at least a minute to the garden or the bus
  garden: number[]; bus: number[]; // seconds per home
  wg: WalkGraph; D: Float64Array; doorAnchors: Anchor[]; gardenAnchors: Anchor[]; stopAnchors: Anchor[];
  crossPts: { a: Anchor; streets: string[] }[];
}

/** The garden in the middle of the block (config: a point inside / next to it). */
export function gardenPolys(B: Block): Pt[][] {
  const g = B.cfg.garden;
  let near: Pt = g.near ?? [0, 0];
  if (g.nearLonLat) near = toLocal(B.raw, g.nearLonLat);
  const polys = B.raw.background.green.map((f) => { const pts: Pt[] = []; for (let i = 0; i < f.length; i += 2) pts.push([f[i], f[i + 1]]); return pts; });
  const dist = (pts: Pt[]) => (inside(pts, near[0], near[1]) ? 0 : Math.min(...pts.map((p) => Math.hypot(p[0] - near[0], p[1] - near[1]))));
  // the garden can be drawn in several pieces: take every green area within 15 m of the given point
  const out = polys.filter((p) => dist(p) < 15);
  if (out.length) return out;
  let best: Pt[] = [], bd = Infinity;
  for (const p of polys) { const d = dist(p); if (d < bd) { bd = d; best = p; } }
  return best.length ? [best] : [];
}
export function gardenPoly(B: Block): Pt[] { return gardenPolys(B)[0] ?? []; }

function gardenGates(B: Block, G: Graph): Anchor[] {
  // entrances: the nearest sidewalk point to the garden's edge, wherever a sidewalk runs along it
  const out: Anchor[] = [];
  for (const poly of gardenPolys(B)) for (const p of poly) {
    const a = snap(G, p, ['sidewalk', 'lev']);
    if (!a || Math.hypot(a.p[0] - p[0], a.p[1] - p[1]) > 22) continue;
    if (out.every((o) => Math.hypot(o.p[0] - a.p[0], o.p[1] - a.p[1]) > 20)) out.push(a);
  }
  if (!out.length) for (const poly of gardenPolys(B)) for (const p of poly) { const a = snap(G, p, ['sidewalk', 'lev']); if (a && out.every((o) => Math.hypot(o.p[0] - a.p[0], o.p[1] - a.p[1]) > 20)) out.push(a); }
  return out;
}

/** The corners and 2 points along each surrounding street, on the block side. */
function crossPoints(B: Block, G: Graph): { a: Anchor; streets: string[] }[] {
  const out: { a: Anchor; streets: string[] }[] = [];
  const names = B.streets.filter((k) => B.cfg.streets[k].boundary).map((k) => B.cfg.streets[k].name);
  for (const name of names) {
    const es = G.edges.filter((e) => e.kind === 'sidewalk' && e.street === name && inside(B.boundary, ...mid(e.poly)));
    const tot = es.reduce((a, e) => a + e.poly.len, 0);
    for (const f of [1 / 3, 2 / 3]) {
      let d = f * tot;
      for (const e of es) { if (d <= e.poly.len) { out.push({ a: { e: e.id, s: d, p: pointAt(e.poly, d) }, streets: [name] }); break; } d -= e.poly.len; }
    }
  }
  for (const node of B.cfg.blockCorners ?? Object.keys(B.cfg.corners)) {
    const c = B.nodes.get(node)!;
    // the corner of the block: sidewalk point inside the block nearest to the junction
    let best: Anchor | null = null, bd = Infinity;
    for (const e of G.edges) {
      if (e.kind !== 'sidewalk' || !names.includes(e.street ?? '')) continue;
      for (const s of [0, e.poly.len]) { const p = pointAt(e.poly, s); const d = Math.hypot(p[0] - c[0], p[1] - c[1]); if (d < bd && inside(B.boundary, p[0], p[1])) { bd = d; best = { e: e.id, s, p }; } }
    }
    if (best) out.push({ a: best, streets: B.segs.filter((sg) => (sg.a === node || sg.b === node) && !isArm(sg) && !isInner(sg)).map((sg) => segName(B, sg)) });
  }
  return out;
}
function mid(p: Poly): [number, number] { const q = pointAt(p, p.len / 2); return [q[0], q[1]]; }

export function evaluate(B: Block, base: Graph, passages: Passage[], ref?: WalkResult): WalkResult {
  const wg = withPassages(B, base, passages);
  const G = wg.G, D = allPairs(G);
  const da = doors(B, base).map((d) => reanchor(G, d.p));
  const gates = gardenGates(B, base).map((g) => reanchor(G, g.p));
  const stops = B.raw.busStops.map((s) => reanchor(G, s.p));
  const cps = crossPoints(B, base).map((c) => ({ a: reanchor(G, c.a.p), streets: c.streets }));
  const garden = da.map((a) => Math.min(...gates.map((g) => anchorTime(G, D, a, g))));
  const bus = da.map((a) => Math.min(...stops.map((s) => anchorTime(G, D, a, s))));
  let cs = 0, cn = 0;
  for (let i = 0; i < cps.length; i++) for (let j = i + 1; j < cps.length; j++) {
    if (cps[i].streets.some((x) => cps[j].streets.includes(x))) continue;
    cs += anchorTime(G, D, cps[i].a, cps[j].a); cn++;
  }
  const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / Math.max(1, x.length);
  let gainers = 0;
  if (ref) for (let i = 0; i < da.length; i++) if (ref.garden[i] - garden[i] >= 60 || ref.bus[i] - bus[i] >= 60) gainers++;
  return { toGarden: mean(garden) / 60, toBus: mean(bus) / 60, cross: cn ? cs / cn / 60 : 0, gainers, garden, bus, wg, D, doorAnchors: da, gardenAnchors: gates, stopAnchors: stops, crossPts: cps };
}

/** Seconds from a point to every node (for the isochrone view). */
export function fromPoint(G: Graph, D: Float64Array, p: Pt): Float64Array {
  const a = snap(G, p, ['sidewalk', 'lev', 'passage'])!;
  const N = G.nodes.length, e = G.edges[a.e], f = a.s / e.poly.len, out = new Float64Array(N);
  for (let j = 0; j < N; j++) out[j] = Math.min(e.sec * f + D[e.a * N + j], e.sec * (1 - f) + D[e.b * N + j]);
  return out;
}

/** Polyline of the quickest walk between two anchors (for animating walkers). */
export function routePts(G: Graph, D: Float64Array, x: Anchor, y: Anchor): Pt[] {
  const N = G.nodes.length, ex = G.edges[x.e], ey = G.edges[y.e];
  if (x.e === y.e) return [x.p, y.p];
  const fx = x.s / ex.poly.len, fy = y.s / ey.poly.len;
  let best = Infinity, u0 = 0, t0 = 0;
  for (const [a, ca] of [[ex.a, ex.sec * fx], [ex.b, ex.sec * (1 - fx)]] as [number, number][])
    for (const [b, cb] of [[ey.a, ey.sec * fy], [ey.b, ey.sec * (1 - fy)]] as [number, number][]) {
      const c = ca + D[a * N + b] + cb;
      if (c < best) { best = c; u0 = a; t0 = b; }
    }
  if (!isFinite(best)) return [x.p, y.p];
  const pts: Pt[] = [x.p, G.nodes[u0].p];
  let u = u0, guard = 0;
  while (u !== t0 && guard++ < 400) {
    let next: PEdge | null = null;
    for (const e of G.adj[u]) {
      const v = e.a === u ? e.b : e.a;
      if (Math.abs(e.sec + D[v * N + t0] - D[u * N + t0]) < 1e-6) { next = e; break; }
    }
    if (!next) break;
    const v = next.a === u ? next.b : next.a;
    const seg = next.a === u ? next.poly.pts : [...next.poly.pts].reverse();
    pts.push(...seg.slice(1));
    u = v;
  }
  pts.push(y.p);
  return pts;
}

/** Edge ids along the quickest walk between two anchors (the partial end edges included). */
export function pathEdges(G: Graph, D: Float64Array, x: Anchor, y: Anchor): number[] {
  const N = G.nodes.length, ex = G.edges[x.e], ey = G.edges[y.e];
  if (x.e === y.e) return [x.e];
  const fx = x.s / ex.poly.len, fy = y.s / ey.poly.len;
  let best = Infinity, u0 = 0, t0 = 0;
  for (const [a, ca] of [[ex.a, ex.sec * fx], [ex.b, ex.sec * (1 - fx)]] as [number, number][])
    for (const [b, cb] of [[ey.a, ey.sec * fy], [ey.b, ey.sec * (1 - fy)]] as [number, number][]) {
      const c = ca + D[a * N + b] + cb;
      if (c < best) { best = c; u0 = a; t0 = b; }
    }
  if (!isFinite(best)) return [];
  const out = [x.e];
  let u = u0, guard = 0;
  while (u !== t0 && guard++ < 400) {
    let next: PEdge | null = null;
    for (const e of G.adj[u]) { const v = e.a === u ? e.b : e.a; if (Math.abs(e.sec + D[v * N + t0] - D[u * N + t0]) < 1e-6) { next = e; break; } }
    if (!next) break;
    out.push(next.id);
    u = next.a === u ? next.b : next.a;
  }
  out.push(y.e);
  return out;
}

/** Quickest walk with the places where a walker stops for a red light (signalised crossings). */
export function routeWalk(G: Graph, D: Float64Array, x: Anchor, y: Anchor, rnd: () => number): { pts: Pt[]; stops: { s: number; wait: number }[] } {
  const N = G.nodes.length, ex = G.edges[x.e], ey = G.edges[y.e];
  if (x.e === y.e) return { pts: [x.p, y.p], stops: [] };
  const fx = x.s / ex.poly.len, fy = y.s / ey.poly.len;
  let best = Infinity, u0 = 0, t0 = 0;
  for (const [a, ca] of [[ex.a, ex.sec * fx], [ex.b, ex.sec * (1 - fx)]] as [number, number][])
    for (const [b, cb] of [[ey.a, ey.sec * fy], [ey.b, ey.sec * (1 - fy)]] as [number, number][]) {
      const c = ca + D[a * N + b] + cb;
      if (c < best) { best = c; u0 = a; t0 = b; }
    }
  if (!isFinite(best)) return { pts: [x.p, y.p], stops: [] };
  const pts: Pt[] = [x.p, G.nodes[u0].p];
  const stops: { s: number; wait: number }[] = [];
  let len = Math.hypot(G.nodes[u0].p[0] - x.p[0], G.nodes[u0].p[1] - x.p[1]);
  let u = u0, guard = 0;
  while (u !== t0 && guard++ < 400) {
    let next: PEdge | null = null;
    for (const e of G.adj[u]) { const v = e.a === u ? e.b : e.a; if (Math.abs(e.sec + D[v * N + t0] - D[u * N + t0]) < 1e-6) { next = e; break; } }
    if (!next) break;
    const v = next.a === u ? next.b : next.a;
    const seg = next.a === u ? next.poly.pts : [...next.poly.pts].reverse();
    const extra = next.sec - next.poly.len / WALK;
    if (next.kind === 'crossing' && extra > 3) {
      // a random arrival meets red with probability (C-g)/C and then waits up to the full red
      const red = 50, C = 90;
      if (rnd() < red / C) stops.push({ s: len, wait: rnd() * red });
    }
    pts.push(...seg.slice(1));
    len += next.poly.len;
    u = v;
  }
  pts.push(y.p);
  return { pts, stops };
}
