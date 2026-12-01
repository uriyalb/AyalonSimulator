// Question 2: directions on Hissin and Lev Avraham vs parking, access and through traffic.
// Same method as yonatanback.com/block (reachability from every entrance, the loop back to a street),
// plus a deterministic expected cruising distance: with occupancy p every space passed is free with
// probability (1-p). Spaces sit where they were painted on the kerb, so their position matters.
import type { Block, Seg, Strip } from './block';
import { stripOffsets, isInner, type Mode } from './block';
import { buildNet, specFromSettings, assign, type Arc, type LaneSpec, type Net, type Result, type OD } from './assign';
import type { Pt } from '../engine/geom';
import { mkPoly, offset, distToPoly } from '../engine/geom';

export type { Mode };
export type PointId = string;
/** Question-2 decision points of this block (from its config). */
export function points(B: Block): PointId[] { return B.cfg.points.map((p) => p.id); }
export function pointName(B: Block, id: PointId): string { return B.cfg.points.find((p) => p.id === id)?.name ?? id; }
export function todayModes(B: Block): Record<PointId, Mode> { return Object.fromEntries(B.cfg.points.map((p) => [p.id, p.today])); }

const LANE1 = 3.2, LANE2 = 2.9, PARK = 2.1, SPOT = 5.5, END = 6;
export const INNER_SHARE = 0.3;

export function segsOf(B: Block, id: PointId): Seg[] { return (B.cfg.points.find((p) => p.id === id)?.segs ?? []).map((x) => B.byId.get(x)!).filter(Boolean); }
export function pointOfSeg(B: Block, seg: Seg): PointId | undefined { return B.cfg.points.find((p) => p.segs.includes(seg.id))?.id; }
export function rowOf(B: Block, seg: Seg): number { return isInner(seg) ? seg.inner!.row : B.cfg.streets[seg.street].row; }
export function minWalkOf(B: Block, seg: Seg): number { return isInner(seg) ? seg.inner!.minWalk ?? 1.8 : B.cfg.streets[seg.street].minWalk ?? 2.2; }
export const carriageOf = (B: Block, seg: Seg) => rowOf(B, seg) - 2 * minWalkOf(B, seg);
export const lanesWidth = (mode: Mode) => (mode === 'two' ? 2 * LANE2 : mode === 'none' ? 0 : LANE1);

// ---------- a garage ramp on a segment changes its surface (set by evalGarage in garage.ts) ----------
export type Side = 'L' | 'R';
/** The ramp's strip on a segment: its side ('C' = the whole carriageway), width, stretch and the surface left beside it. */
export interface RampSurf { side: Side | 'C'; w: number; from: number; to: number; mode: Mode; closes: boolean }
const RAMPS = new WeakMap<Block, Map<string, RampSurf>>();
export function setRamps(B: Block, m: Map<string, RampSurf>) { RAMPS.set(B, m); }
export function rampOf(B: Block, seg: Seg): RampSurf | undefined { return RAMPS.get(B)?.get(seg.id); }
/** The direction mode cars actually get on a segment (a ramp can narrow it to one-way or close it). */
export function effMode(B: Block, seg: Seg, mode: Mode): Mode { return rampOf(B, seg)?.mode ?? mode; }

/** Parking sides that fit next to the lanes of a mode (null = the mode does not fit). */
export function parkingSides(B: Block, seg: Seg, mode: Mode): number | null {
  const carriage = carriageOf(B, seg);
  const r = rampOf(B, seg);
  // beside a ramp: parking only in the ramp's own strip, before and after it
  if (r) return r.side !== 'C' && r.w >= PARK ? 1 : 0;
  const lanes = lanesWidth(mode);
  if (lanes > carriage + 1e-6) return null;
  if (mode === 'none') return 0;
  return Math.min(2, Math.floor((carriage - lanes) / PARK + 1e-6));
}

// ---------- painted kerbs ----------
/** Parking stretches per segment and side, metres along the segment (a -> b). */
export type Paint = Record<string, Record<Side, [number, number][]>>;

export function defaultPaint(B: Block, modes: Record<PointId, Mode>): Paint {
  const p: Paint = {};
  for (const id of points(B)) for (const seg of segsOf(B, id)) {
    const n = parkingSides(B, seg, modes[id]) ?? 0;
    const full: [number, number][] = [[END, seg.len - END]];
    const r = rampOf(B, seg);
    if (r) { p[seg.id] = { L: r.side === 'L' && n ? full : [], R: r.side === 'R' && n ? full : [] }; continue; }
    p[seg.id] = { L: n >= 2 ? full : [], R: n >= 1 ? full : [] };
  }
  return p;
}
/** Keep painting consistent with what the width allows (drop the side with less parking first). */
export function fitPaint(B: Block, modes: Record<PointId, Mode>, paint: Paint): Paint {
  const out: Paint = JSON.parse(JSON.stringify(paint));
  for (const id of points(B)) for (const seg of segsOf(B, id)) {
    const n = parkingSides(B, seg, modes[id]) ?? 0;
    const x = out[seg.id] ?? (out[seg.id] = { L: [], R: [] });
    const len = (s: Side) => x[s].reduce((a, [p, q]) => a + q - p, 0);
    if (n === 0) { x.L = []; x.R = []; }
    const r = rampOf(B, seg);
    if (r) { if (r.side !== 'L') x.L = []; if (r.side !== 'R') x.R = []; continue; }
    if (n === 1 && x.L.length && x.R.length) { if (len('L') > len('R')) x.R = []; else x.L = []; }
  }
  return out;
}
export function sidesUsed(paint: Paint, seg: Seg): { L: boolean; R: boolean } {
  const x = paint[seg.id];
  return { L: !!x?.L.length, R: !!x?.R.length };
}

/** Cross-section of an inner segment from its mode and which kerbs carry parking. */
export function modeStrips(B: Block, seg: Seg, mode: Mode, paint?: Paint): Strip[] {
  const row = rowOf(B, seg);
  const r = rampOf(B, seg);
  if (r) {
    const m = r.mode;
    const lanes: Strip[] = m === 'none' ? [] : m === 'two' ? [{ kind: 'lane', width: LANE2, dir: 'back' }, { kind: 'lane', width: LANE2, dir: 'fwd' }] : [{ kind: 'lane', width: LANE1, dir: m }];
    const ramp: Strip = { kind: 'ramp', width: r.w };
    const sw = (row - lanes.reduce((a, s) => a + s.width, 0) - r.w) / 2;
    const mid = r.side === 'L' ? [ramp, ...lanes] : r.side === 'R' ? [...lanes, ramp] : [ramp];
    return [{ kind: 'sidewalk', width: sw }, ...mid, { kind: 'sidewalk', width: sw }];
  }
  if (mode === 'none') return [{ kind: 'sidewalk', width: row }];
  const n = parkingSides(B, seg, mode) ?? 0;
  const used = paint ? sidesUsed(paint, seg) : { L: n >= 2, R: n >= 1 };
  const L = n > 0 && used.L, R = n > 0 && used.R && (n >= 2 || !L);
  const lanes: Strip[] = mode === 'two' ? [{ kind: 'lane', width: LANE2, dir: 'back' }, { kind: 'lane', width: LANE2, dir: 'fwd' }] : [{ kind: 'lane', width: LANE1, dir: mode }];
  const w = lanes.reduce((a, s) => a + s.width, 0) + (+L + +R) * PARK, sw = (row - w) / 2;
  const P: Strip = { kind: 'parking', width: PARK };
  return [{ kind: 'sidewalk', width: sw }, ...(L ? [P] : []), ...lanes, ...(R ? [P] : []), { kind: 'sidewalk', width: sw }];
}

/** Kerb line used for painting / drawing a side's parking (lateral offset from the axis). */
export function kerbOffset(B: Block, seg: Seg, mode: Mode, side: Side): number {
  const r = rampOf(B, seg);
  if (r) { const ss = modeStrips(B, seg, mode), o = stripOffsets(ss), i = ss.findIndex((x) => x.kind === 'ramp'); return o[i] + (side === 'L' ? 1 : -1) * (r.w - PARK) / 2; }
  const row = rowOf(B, seg), n = parkingSides(B, seg, mode) ?? 0;
  const lanes = mode === 'two' ? 2 * LANE2 : mode === 'none' ? 0 : LANE1;
  const half = (lanes + Math.max(1, n) * PARK) / 2;
  void row;
  return (side === 'L' ? 1 : -1) * (half - PARK / 2);
}

/** Space positions (metres along the segment, a -> b) for a painted side, skipping tree pits. */
export function spacesOf(B: Block, seg: Seg, side: Side, paint: Paint, mode: Mode, trees: Pt[]): number[] {
  const iv = paint[seg.id]?.[side] ?? [];
  if (!iv.length) return [];
  const line = mkPoly(offset(seg.poly.pts, kerbOffset(B, seg, mode, side) + (side === 'L' ? 1 : -1) * 1.2));
  const pits: number[] = [];
  for (const t of trees) { const r = distToPoly(line, t[0], t[1]); if (r.d < 1.8 && r.s > 0 && r.s < line.len) pits.push(r.s); }
  const out: number[] = [];
  const r = rampOf(B, seg);
  for (const [a, b] of iv) {
    for (let s = a; s + SPOT <= b + 1e-6; s += SPOT) {
      if (pits.some((p) => p > s - 1.2 && p < s + SPOT + 1.2)) continue;
      if (r && s + SPOT > r.from - END && s < r.to + END) continue; // the ramp and its approach
      out.push(s + SPOT / 2);
    }
  }
  return out;
}

export function specFor(B: Block, modes: Record<PointId, Mode>) {
  const over: Record<string, LaneSpec | null> = {};
  for (const id of points(B)) for (const seg of segsOf(B, id)) {
    const m = effMode(B, seg, modes[id]);
    over[seg.id] = m === 'none' ? null : { fwd: m === 'back' ? 0 : 1, back: m === 'fwd' ? 0 : 1, busFwd: false, busBack: false, parking: parkingSides(B, seg, m) ?? 0 };
  }
  return specFromSettings(B.today, over);
}

// -------- routing on arcs (no U-turns), distances in metres --------
function dijkstra(net: Net, starts: Arc[], goal: (a: Arc) => boolean, B: Block): Arc[] | null {
  const dist = new Map<Arc, number>(), prev = new Map<Arc, Arc>(), done = new Set<Arc>(), q: Arc[] = [];
  for (const s of starts) if (s.lanes > 0) { dist.set(s, s.seg.len); q.push(s); }
  while (q.length) {
    let bi = 0;
    for (let i = 1; i < q.length; i++) if (dist.get(q[i])! < dist.get(q[bi])!) bi = i;
    const a = q.splice(bi, 1)[0];
    if (done.has(a)) continue;
    done.add(a);
    if (goal(a)) { const p = [a]; let x = a; while (prev.has(x)) { x = prev.get(x)!; p.unshift(x); } return p; }
    if (net.gates.has(a.to)) continue;
    for (const n of net.out.get(a.to) ?? []) {
      if (n.lanes <= 0 || n.seg === a.seg || (n.seg.parent && n.seg.parent === a.seg.parent)) continue;
      const d = dist.get(a)! + n.seg.len;
      if (!dist.has(n) || d < dist.get(n)!) { dist.set(n, d); prev.set(n, a); q.push(n); }
    }
  }
  return null;
}
const plen = (p: Arc[]) => p.reduce((s, a) => s + a.seg.len, 0);

export interface ParkingResult {
  spots: number; perPoint: { id: PointId; spots: number; reach: number; loop: number | null }[];
  singleEntry: number; cruise: number; cruiseTime: number; giveUp: number; through: number;
  tours: { gate: string; arcs: Arc[] }[]; spaces: Map<Seg, { side: Side; s: number }[]>; net: Net;
  /** the traffic model with this layout (and the garage's trips) */
  traffic: Result;
  /** most cars per hour on any one inner segment, garage traffic included */
  innerCars: number;
  /** kerb occupancy used for the search (lower when a garage takes some of the drivers) */
  occ: number;
}
/** What the garage adds to a parking evaluation (from garage.ts). */
export interface GarageIn { arcs: Arc[]; od: OD[]; gates: string[]; active: boolean; diverted: number; dwell: number; sink?: string }

export function parking(B: Block, modes: Record<PointId, Mode>, occupancy0: number, paint: Paint, trees: Pt[], garage?: GarageIn | null): ParkingResult {
  const g = garage?.active ? garage : null;
  const net = buildNet(B, specFor(B, modes), g?.arcs, g?.gates);
  const entries = B.cfg.arms.filter((a) => a.dir !== 'out').map((a) => a.to);
  const spaces = new Map<Seg, { side: Side; s: number }[]>();
  for (const id of points(B)) for (const seg of segsOf(B, id)) {
    const list: { side: Side; s: number }[] = [];
    for (const side of ['L', 'R'] as Side[]) for (const s of spacesOf(B, seg, side, paint, modes[id], trees)) list.push({ side, s });
    spaces.set(seg, list);
  }
  const nSp = (seg: Seg) => spaces.get(seg)?.length ?? 0;
  const perPoint = points(B).map((id) => {
    const segs = segsOf(B, id);
    const arcs = net.arcs.filter((a) => segs.includes(a.seg) && a.lanes > 0);
    let reach = 0;
    for (const g of entries) if (arcs.length && dijkstra(net, net.out.get(g) ?? [], (a) => segs.includes(a.seg), B)) reach++;
    let loop: number | null = null;
    for (const a of arcs) { const p = dijkstra(net, (net.out.get(a.to) ?? []).filter((n) => !segs.includes(n.seg)), (x) => segs.includes(x.seg), B); if (p) loop = Math.min(loop ?? Infinity, plen(p)); }
    return { id, spots: segs.reduce((s, x) => s + nSp(x), 0), reach, loop };
  });
  const total = perPoint.reduce((s, x) => s + x.spots, 0);
  // drivers who now park in the garage no longer look for a kerb space. Only some of them would have
  // looked in these inner streets (the rest on the surrounding ones): INNER_SHARE. Dwell in hours.
  const occupancy = g && total ? Math.max(0.8, Math.min(occupancy0, occupancy0 - (INNER_SHARE * g.diverted * g.dwell) / total)) : occupancy0;
  const pSegs = [...spaces.keys()].filter((s) => nSp(s) > 0);
  let cruise = 0, giveUp = 0, w = 0;
  const tours: ParkingResult['tours'] = [];
  const CAP = 2500;
  for (const g of entries) {
    const gw = B.cfg.gateCars[g] ?? 50;
    for (const t of pSegs) {
      const ww = gw * nSp(t);
      const first = dijkstra(net, net.out.get(g) ?? [], (a) => a.seg === t, B);
      if (!first) continue;
      const route: Arc[] = [...first];
      let visited = new Set<Seg>([t]), cur = first[first.length - 1], len = 0;
      while (len < CAP) {
        let left = pSegs.filter((x) => !visited.has(x));
        if (!left.length) { visited = new Set(); left = pSegs; }
        const tgt = new Set(left);
        const nx = dijkstra(net, (net.out.get(cur.to) ?? []).filter((n) => n.seg !== cur.seg), (a) => tgt.has(a.seg), B);
        if (!nx) break;
        route.push(...nx); cur = nx[nx.length - 1]; visited.add(cur.seg); len += plen(nx);
      }
      tours.push({ gate: g, arcs: route });
      // walk the route from the first parking street, meeting spaces at their painted positions
      let d = 0, e = 0, pNone = 1, started = false;
      for (const a of route) {
        const sp = spaces.get(a.seg) ?? [];
        if (sp.length) started = true;
        if (!started) continue;
        const pos = sp.map((x) => (a.dir === 'fwd' ? x.s : a.seg.len - x.s)).sort((x, y) => x - y);
        for (const p of pos) { if (d + p >= CAP) break; e += (d + p) * pNone * (1 - occupancy); pNone *= occupancy; }
        d += a.seg.len;
        if (d >= CAP) break;
      }
      e += Math.min(d, CAP) * pNone;
      cruise += e * ww; giveUp += pNone * ww; w += ww;
    }
  }
  const r = assign(B, B.today, specFor(B, modes), g ? { extraArcs: g.arcs, extraOD: g.od, extraGates: g.gates } : {});
  let through = 0, innerCars = 0;
  for (const seg of B.cfg.points.flatMap((p) => segsOf(B, p.id))) {
    // through traffic: gate-to-gate trips only (the garage's own trips start or end at its node)
    const onSeg = r.net.arcs.filter((a) => a.seg === seg).reduce((s, a) => s + (r.flow.get(a) ?? 0), 0);
    const gar = r.net.arcs.filter((a) => a.seg.parent === seg).reduce((s, a) => s + (r.flow.get(a) ?? 0), 0);
    const garThrough = g ? throughGarage(r, seg, g.sink ?? 'GAR') : 0;
    through = Math.max(through, onSeg - garThrough);
    innerCars = Math.max(innerCars, onSeg + gar);
  }
  return {
    spots: total, perPoint, singleEntry: perPoint.filter((x) => x.spots > 0 && x.reach === 1).length,
    cruise: w ? cruise / w : 0, cruiseTime: w ? cruise / w / (15 / 3.6) : 0, giveUp: w ? giveUp / w : 0, through, tours, spaces, net,
    traffic: r, innerCars, occ: occupancy,
  };
}
/** Flow on a segment that belongs to trips to or from the garage. */
function throughGarage(r: Result, seg: Seg, sink: string): number {
  let v = 0;
  for (const rt of r.routes) if ((rt.o === sink || rt.d === sink) && rt.arcs.some((a) => a.seg === seg)) v += rt.v;
  return v;
}
/** Cars per hour that drive through the tunnel (in by one ramp, out by another, not parking). */
export function tunnelFlow(r: Result, sink: string): number {
  let v = 0;
  for (const rt of r.routes) if (rt.o !== sink && rt.d !== sink && rt.arcs.some((a) => a.to === 'GAR')) v += rt.v;
  return v;
}
export { stripOffsets };
