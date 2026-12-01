// Question 3: walking network of the block (both sidewalks of every street, crossings at junctions with
// the mean signal wait, Lev Avraham) plus passages drawn by the user. Shortest walking times between
// building entrances, bus stops and destinations, before and after.
import type { Pt } from '../engine/geom';
import { mkPoly, offset, cut, distToPoly, segIntersect, type Poly } from '../engine/geom';
import type { Block, Seg } from './block';
import { sidewalk, isInner, isArm, segName, innerStrips, toLocal } from './block';

export const WALK = 1.3; // m/s
export interface PNode { id: number; p: Pt; gate?: boolean }
export interface PEdge { id: number; a: number; b: number; poly: Poly; sec: number; kind: 'sidewalk' | 'crossing' | 'corner' | 'passage' | 'lev' | 'door'; street?: string; passage?: number }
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

const pedOnly = (seg: Seg) => isInner(seg) && seg.inner!.dir === 'none';
function walkHalf(B: Block, seg: Seg): { off: number; carriage: number } {
  if (isArm(seg)) { const r = seg.arm!.row; return { off: r / 2 - 2, carriage: r - 8 }; }
  if (pedOnly(seg)) return { off: 0, carriage: 0 };
  if (isInner(seg)) { const c = seg.inner!, sw = innerStrips(c.row, c.minWalk ?? 1.8, c.dir)[0].width; return { off: c.row / 2 - sw / 2, carriage: c.row - 2 * sw }; }
  const c = B.cfg.streets[seg.street], s = B.today[seg.street];
  const sw = sidewalk(c, s);
  return { off: c.row / 2 - sw / 2, carriage: c.row - 2 * sw };
}

/** Base walking graph (without passages). */
export function baseGraph(B: Block): Graph {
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
    const others = ends.get(n)!.filter((x) => x.seg !== seg).map((x) => walkHalf(B, x.seg).carriage / 2);
    return Math.min(14, Math.max(4, Math.max(0, ...others) + 2));
  };
  // sidewalk lines: left/right of each segment (a->b), trimmed at both ends
  const sideEnd = new Map<string, number>(); // `${seg}:${side}:${a|b}` -> node
  for (const seg of B.segs) {
    const { off } = walkHalf(B, seg);
    const sides: ('L' | 'R' | 'C')[] = pedOnly(seg) ? ['C'] : ['L', 'R'];
    for (const side of sides) {
      const base = mkPoly(offset(seg.poly.pts, side === 'L' ? off : side === 'R' ? -off : 0));
      const pts = cut(base, setback(seg.a, seg), base.len - setback(seg.b, seg));
      const na = addNode(G, pts[0], B.gates.has(seg.a)), nb = addNode(G, pts[pts.length - 1], B.gates.has(seg.b));
      sideEnd.set(`${seg.id}:${side}:a`, na); sideEnd.set(`${seg.id}:${side}:b`, nb);
      addEdge(G, na, nb, pts, pedOnly(seg) ? 'lev' : 'sidewalk', 0, { street: segName(B, seg) });
    }
  }
  // corners and crossings
  for (const [n, arms] of ends) {
    if (B.gates.has(n) || arms.length < 2) continue;
    arms.sort((x, y) => x.ang - y.ang);
    const signal = !!B.cfg.corners[n];
    // outward left of an arm = segment-left if the junction is the segment's a end
    const endOf = (x: { seg: Seg; atA: boolean }, outward: 'left' | 'right') => {
      if (pedOnly(x.seg)) return sideEnd.get(`${x.seg.id}:C:${x.atA ? 'a' : 'b'}`)!;
      const side = (outward === 'left') === x.atA ? 'L' : 'R';
      return sideEnd.get(`${x.seg.id}:${side}:${x.atA ? 'a' : 'b'}`)!;
    };
    for (let i = 0; i < arms.length; i++) {
      const A = arms[i], Bm = arms[(i + 1) % arms.length];
      const p = endOf(A, 'left'), q = endOf(Bm, 'right');
      if (p !== q) addEdge(G, p, q, [G.nodes[p].p, G.nodes[q].p], 'corner');
      // crossing over arm A (from its right to its left side)
      if (!pedOnly(A.seg)) {
        const r = endOf(A, 'right'), l = endOf(A, 'left');
        addEdge(G, r, l, [G.nodes[r].p, G.nodes[l].p], 'crossing', signal ? signalWait() : 2);
      }
    }
  }
  return G;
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
