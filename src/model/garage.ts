// A public underground garage under one of the inner streets, reached by ramps in the carriageway.
// The ramp takes width from the street: a one-way ramp (3.5 m) can leave a surface lane next to it, a
// two-way ramp (6 m) on a narrow street closes the surface to through traffic. The garage adds car trips
// (part of them new, "induced" by the extra parking) and people walking between its stairs and homes.
import { mkPoly, offset, at, cut, type Pt, type Poly } from '../engine/geom';
import type { Block, Seg, Mode } from './block';
import { stripOffsets } from './block';
import type { Arc, OD, Result } from './assign';
import {
  carriageOf, lanesWidth, modeStrips, pointOfSeg, setRamps, type PointId, type RampSurf, type Side, type GarageIn,
} from './parking';
import { baseGraph, allPairs, doors, snap, anchorTime, pathEdges, type Graph, type Anchor } from './walk';

export type RampType = 'in' | 'out' | 'two';
/** A ramp drawn on a segment, s0 -> s1 in metres along the segment (a -> b); cars drive s0 -> s1. */
export interface Ramp { seg: string; s0: number; s1: number; type: RampType }
export interface Garage {
  spaces: number; ramps: Ramp[]; exits?: Pt[];
  /** cars may also drive through: down one ramp, along the tunnel under the street, up another */
  through?: boolean;
}
export interface GarageCfg {
  segs: string[]; spaces: [number, number, number, number];
  /** car movements (in + out) per space in the peak hour */
  turnover: number;
  /** share of the garage's trips that are new car trips because the parking is there */
  induced: number;
  rampW: { one: number; two: number }; minLen: number; maxLen: number;
  /** cars per hour one entry lane can take (barrier / ticket) */
  laneCap: number;
  /** mean parking duration, hours */
  dwell: number;
  verify?: string;
}
export const garageCfg = (B: Block) => (B.cfg as unknown as { garage?: GarageCfg }).garage;

export interface RampEval {
  ramp: Ramp; seg: Seg; ok: boolean; msg: string; dir: 'fwd' | 'back'; side: Side | 'C'; off: number; w: number;
  closes: boolean; surface: Mode; mouth: number; bottom: number;
  /** the ramp strip's centre line, s0 -> s1 */
  line: Poly;
}
export interface GarageEval extends GarageIn {
  ramps: RampEval[]; canIn: boolean; canOut: boolean;
  entries: number; exits: number; induced: number; rampCap: number; queue: boolean; msg: string;
  /** the node trips to the garage end at ('GAR', or 'GARP' when the tunnel lets cars through 'GAR') */
  sink: string;
  /** the tunnel under the street between the ramps (when through is on and possible) */
  tunnel: Pt[] | null;
}

const KMH = (v: number) => v / 3.6;

/** Evaluate the ramps against the street widths and the current directions; set the segments' surfaces. */
export function evalGarage(B: Block, g: Garage | null, modes: Record<PointId, Mode>): GarageEval {
  const cfg = garageCfg(B);
  const surf = new Map<string, RampSurf>();
  setRamps(B, surf); // filled below; the strips of a segment with a ramp read it
  const out: GarageEval = { ramps: [], arcs: [], od: [], gates: [], active: false, diverted: 0, dwell: cfg?.dwell ?? 0.75, canIn: false, canOut: false, entries: 0, exits: 0, induced: 0, rampCap: 0, queue: false, msg: '', sink: 'GAR', tunnel: null };
  if (!cfg || !g || !g.ramps.length) return out;
  const bottoms: { k: number; seg: Seg; s: number; type: RampType }[] = [];
  for (const [k, r0] of g.ramps.entries()) {
    const seg = B.byId.get(r0.seg);
    if (!seg) continue;
    const pid = pointOfSeg(B, seg)!, mode = modes[pid] ?? 'fwd', L = seg.len, carr = carriageOf(B, seg);
    const r: Ramp = { ...r0 };
    const two = r.type === 'two', w = two ? cfg.rampW.two : cfg.rampW.one;
    let dir: 'fwd' | 'back' = r.s1 >= r.s0 ? 'fwd' : 'back';
    const plaza = mode === 'none';
    if (two || plaza) {
      // a two-way ramp, or any ramp under a street kept for pedestrians, starts at a junction:
      // its mouth snaps to the nearer end of the segment and the ramp runs in under the street
      const len = Math.abs(r.s1 - r.s0), mouth0 = r.type === 'out' ? r.s1 : r.s0, atA = mouth0 < L / 2;
      if (r.type === 'out') { r.s1 = atA ? 0 : L; r.s0 = atA ? len : L - len; dir = atA ? 'back' : 'fwd'; }
      else { r.s0 = atA ? 0 : L; r.s1 = atA ? len : L - len; dir = atA ? 'fwd' : 'back'; }
    }
    let ok = true, msg = '', surface: Mode = mode, closes = false;
    const left = carr - w, need = lanesWidth(mode);
    if (!two && !plaza && mode !== 'two' && mode !== dir) { ok = false; msg = 'הרמפה נגד כיוון הרחוב: הפכו את אחד מהם'; }
    if (plaza) { surface = 'none'; msg = 'הרמפה יורדת מהצומת אל מתחת לרחוב, והרחוב נשאר להולכי רגל'; }
    else if (left + 1e-6 >= need) surface = mode;
    else if (!two && left + 1e-6 >= lanesWidth('fwd') && ok) { surface = dir; msg = msg || 'ליד הרמפה נשאר נתיב אחד, אז הקטע נהיה חד-סטרי'; }
    else { surface = 'none'; closes = true; msg = msg || (two ? 'ברוחב הזה כניסה דו-סטרית סוגרת את הקטע לתנועה עוברת' : 'אין רוחב לנתיב ליד הרמפה: הקטע נסגר לתנועה עוברת'); }
    // the ramp keeps to the right of its driving direction, or takes the whole carriageway
    const side: Side | 'C' = (closes && two) || plaza ? 'C' : dir === 'fwd' ? 'R' : 'L';
    const from = Math.min(r.s0, r.s1), to = Math.max(r.s0, r.s1);
    surf.set(seg.id, { side, w, from, to, mode: surface, closes });
    const ss = modeStrips(B, seg, mode), offs = stripOffsets(ss), ri = ss.findIndex((x) => x.kind === 'ramp');
    const off = ri >= 0 ? offs[ri] : 0;
    const line = mkPoly(sample(seg, r.s0, r.s1, () => off));
    const mouth = r.type === 'out' ? r.s1 : r.s0, bottom = r.type === 'out' ? r.s0 : r.s1;
    out.ramps.push({ ramp: r, seg, ok, msg, dir, side, off, w, closes, surface, mouth, bottom, line });
    if (!ok) continue;
    bottoms.push({ k, seg, s: bottom, type: r.type });
    const rl = Math.abs(r.s1 - r.s0), up = dir === 'fwd' ? seg.a : seg.b, down = dir === 'fwd' ? seg.b : seg.a;
    const laneOff = laneOffsetFor(B, seg, mode, dir);
    if (r.type === 'in' || two) {
      // from the upstream junction along the surface lane to the mouth, then down the ramp
      const u = dir === 'fwd' ? r.s0 : L - r.s0;
      const pts = sample(seg, dir === 'fwd' ? 0 : L, r.s1, (s) => blend(s, r.s0, dir, laneOff, off));
      out.arcs.push(garArc(`gar${k}+`, seg, up, 'GAR', pts, u / KMH(20) + rl / KMH(12) + 12, 3));
      out.canIn = true;
    }
    if (r.type === 'out' || two) {
      if (two) {
        // back up the same ramp to the junction it starts from
        const pts = sample(seg, r.s1, r.s0, () => off - (dir === 'fwd' ? 1 : -1) * w / 4);
        out.arcs.push(garArc(`gar${k}-`, seg, 'GAR', up, pts, rl / KMH(12) + 6, 0.5));
      } else {
        const d = dir === 'fwd' ? L - r.s1 : r.s1;
        const pts = sample(seg, r.s0, dir === 'fwd' ? L : 0, (s) => blend(s, r.s1, dir, off, laneOff));
        out.arcs.push(garArc(`gar${k}-`, seg, 'GAR', down, pts, rl / KMH(12) + d / KMH(20) + 6, 0.5));
      }
      out.canOut = true;
    }
  }
  out.active = out.canIn && out.canOut;
  // the tunnel: cars may drive from an entry ramp to an exit ramp under the street. GAR becomes a junction
  // underground, and trips to the garage end in its parking (GARP)
  if (g.through && out.active) {
    const ins = bottoms.filter((b) => b.type !== 'out'), outs = bottoms.filter((b) => b.type !== 'in');
    const pair = ins.flatMap((a) => outs.filter((b) => b.k !== a.k).map((b) => [a, b] as const))[0];
    if (pair) {
      out.tunnel = tunnelLine(B, cfg, pair[0], pair[1]);
      const half = (out.tunnel ? mkPoly(out.tunnel).len : 0) / 2 / KMH(30);
      for (const a of out.arcs) a.t0 += half;
      const P0 = out.tunnel?.[0] ?? [0, 0];
      out.arcs.push(garArc('garP+', null, 'GAR', 'GARP', [P0, [P0[0] + 0.5, P0[1]]], 10, 3), garArc('garP-', null, 'GARP', 'GAR', [[P0[0] + 0.5, P0[1]], P0], 10, 3));
      out.sink = 'GARP';
    } else out.msg = out.msg || 'למנהרה צריך רמפת כניסה ורמפת יציאה נפרדות';
  }
  out.gates = [out.sink];
  out.msg = out.ramps.find((x) => !x.ok)?.msg ?? (!out.canIn && out.canOut ? 'אין כניסה לחניון: ציירו גם רמפת כניסה' : out.canIn && !out.canOut ? 'אין יציאה מהחניון: ציירו גם רמפת יציאה' : '');
  if (!out.active) return out;
  const E = (g.spaces * cfg.turnover) / 2;
  out.entries = E; out.exits = E;
  out.induced = 2 * E * cfg.induced;
  out.diverted = E * (1 - cfg.induced);
  const inLanes = out.ramps.filter((x) => x.ok && x.ramp.type !== 'out').length;
  out.rampCap = inLanes * cfg.laneCap;
  out.queue = E > out.rampCap;
  out.od = garageOD(B, E, out.sink);
  return out;
}

/** The tunnel's line: along the street's axis from one ramp's bottom to the other's, through the segments between. */
function tunnelLine(B: Block, cfg: GarageCfg, a: { seg: Seg; s: number }, b: { seg: Seg; s: number }): Pt[] | null {
  const segs = cfg.segs.map((id) => B.byId.get(id)!).filter(Boolean);
  // breadth-first over the garage street's segments from a.seg to b.seg
  const prev = new Map<Seg, { from: Seg; node: string } | null>([[a.seg, null]]);
  const q = [a.seg];
  while (q.length) {
    const s = q.shift()!;
    if (s === b.seg) break;
    for (const n of segs) if (!prev.has(n) && (n.a === s.a || n.a === s.b || n.b === s.a || n.b === s.b)) { prev.set(n, { from: s, node: [s.a, s.b].find((x) => x === n.a || x === n.b)! }); q.push(n); }
  }
  if (!prev.has(b.seg)) return null;
  const chain: { seg: Seg; enter?: string }[] = [];
  for (let s: Seg | undefined = b.seg; s; ) { const p = prev.get(s); chain.unshift({ seg: s, enter: p?.node }); s = p?.from; }
  const pts: Pt[] = [];
  chain.forEach((c, i) => {
    const exit = chain[i + 1]?.enter;
    const s0 = i === 0 ? a.s : c.enter === c.seg.a ? 0 : c.seg.len;
    const s1 = i === chain.length - 1 ? b.s : exit === c.seg.a ? 0 : c.seg.len;
    const piece = s0 <= s1 ? cut(c.seg.poly, s0, s1) : cut(c.seg.poly, s1, s0).reverse();
    pts.push(...(pts.length ? piece.slice(1) : piece));
  });
  return pts;
}

function garArc(id: string, parent: Seg | null, from: string, to: string, pts: Pt[], t0: number, rank: number): Arc {
  const poly = mkPoly(pts);
  const seg: Seg = { id, street: 'garage', a: from, b: to, poly, len: poly.len, parent: parent ?? undefined, rank };
  return { id, seg, dir: 'fwd', from, to, lanes: 1, bus: false, parking: false, t0, group: 'garage' };
}
/** Points along a segment from s=a to s=b (either way), at a lateral offset that may vary with s. */
function sample(seg: Seg, a: number, b: number, off: (s: number) => number): Pt[] {
  const n = Math.max(2, Math.ceil(Math.abs(b - a) / 2)), pts: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const s = a + ((b - a) * i) / n, q = at(seg.poly, s), o = off(s);
    pts.push([q.x - q.dy * o, q.y + q.dx * o]);
  }
  return pts;
}
/** Lateral offset that moves smoothly from o1 to o2 over the 10 m before s* (in the driving direction). */
function blend(s: number, sStar: number, dir: 'fwd' | 'back', o1: number, o2: number): number {
  const u = (dir === 'fwd' ? sStar - s : s - sStar) / 10; // 1 = 10 m before, 0 = at s*
  const t = Math.max(0, Math.min(1, 1 - u));
  const e = t * t * (3 - 2 * t);
  return o1 + (o2 - o1) * e;
}
function laneOffsetFor(B: Block, seg: Seg, mode: Mode, dir: 'fwd' | 'back'): number {
  const ss = modeStrips(B, seg, mode), offs = stripOffsets(ss);
  const i = ss.findIndex((x) => x.kind === 'lane' && (x.dir === dir || x.dir === 'both'));
  return i >= 0 ? offs[i] : 0;
}

/** Garage trips: from every entrance (by its traffic) to the garage, and from the garage to every exit. */
function garageOD(B: Block, E: number, sink: string): OD[] {
  const ins = B.cfg.arms.filter((a) => a.dir !== 'out' && (B.cfg.gateCars[a.to] ?? 0) > 0);
  const outs = B.cfg.arms.filter((a) => a.dir !== 'in');
  const wi = ins.reduce((s, a) => s + B.cfg.gateCars[a.to], 0);
  const wo = outs.reduce((s, a) => s + (B.cfg.gateCars[a.to] ?? 150), 0);
  return [
    ...ins.map((a) => ({ o: a.to, d: sink, v: (E * B.cfg.gateCars[a.to]) / wi })),
    ...outs.map((a) => ({ o: sink, d: a.to, v: (E * (B.cfg.gateCars[a.to] ?? 150)) / wo })),
  ];
}

// ---------------- walking from the garage ----------------
type WalkNet = { G: Graph; D: Float64Array; doors: Anchor[] };
const graphs = new WeakMap<Block, Map<string, WalkNet>>();
/** The walking network (cached), with these segments turned into pedestrian plazas. */
export function walkNet(B: Block, ped: Set<string> = new Set()) {
  let m = graphs.get(B);
  if (!m) { m = new Map(); graphs.set(B, m); }
  const key = [...ped].sort().join(',');
  let x = m.get(key);
  if (!x) {
    const G = baseGraph(B, { ped }), D = allPairs(G);
    x = { G, D, doors: doors(B, G).map((d) => snap(G, d.p, ['sidewalk', 'lev'])!).filter(Boolean) };
    m.set(key, x);
  }
  return x;
}
/** Segments of the block closed to cars on the surface. */
export function pedSegs(B: Block, modes: Record<PointId, Mode>): Set<string> {
  const out = new Set<string>();
  for (const p of B.cfg.points) if (modes[p.id] === 'none') for (const s of p.segs) out.add(s);
  return out;
}

/** Default stairs: one on each sidewalk, at the bottom of the first working ramp. */
export function defaultExits(B: Block, ge: GarageEval): Pt[] {
  const r = ge.ramps.find((x) => x.ok) ?? ge.ramps[0];
  if (!r) return [];
  const { G } = walkNet(B), half = (carriageOf(B, r.seg) + 2) / 2 + 0.6;
  const k = r.dir === 'fwd' ? 1 : -1;
  return [r.bottom + 6 * k, r.bottom + 18 * k].map((s, i) => {
    const q = at(r.seg.poly, Math.max(2, Math.min(r.seg.len - 2, s))), o = i ? -half : half;
    return snap(G, [q.x - q.dy * o, q.y + q.dx * o], ['sidewalk', 'lev'])!.p;
  });
}

export interface GarageWalk {
  /** people per hour walking to or from the garage */
  people: number;
  /** mean minutes from the nearest stairs to a home in the block */
  toHome: number;
  /** people per hour on each walking edge (garage walkers only) */
  edges: Map<number, number>;
  stairs: Anchor[];
}
export function garageWalk(B: Block, ge: GarageEval, exits: Pt[], carOcc: number, ped?: Set<string>): GarageWalk {
  const { G, D, doors: ds } = walkNet(B, ped);
  const stairs = exits.map((p) => snap(G, p, ['sidewalk', 'lev'])!).filter(Boolean);
  const people = (ge.entries + ge.exits) * carOcc;
  const edges = new Map<number, number>();
  if (!stairs.length || !ds.length || !ge.active) return { people: ge.active ? people : 0, toHome: 0, edges, stairs };
  let tot = 0;
  const per = people / ds.length;
  for (const d of ds) {
    let best = stairs[0], bt = Infinity;
    for (const s of stairs) { const t = anchorTime(G, D, s, d); if (t < bt) { bt = t; best = s; } }
    tot += bt;
    for (const e of pathEdges(G, D, best, d)) edges.set(e, (edges.get(e) ?? 0) + per);
  }
  return { people, toHome: tot / ds.length / 60, edges, stairs };
}

/** Mean pedestrian wait to cross an unsignalised street (HCM two-way-stop pedestrian delay):
 * d = (e^{v t_c} - v t_c - 1) / v, with v cars per second and t_c = width / 1.2 m/s + 3 s. */
export function crossWait(carsPerHour: number, width: number): number {
  const v = carsPerHour / 3600, tc = width / 1.2 + 3;
  if (v < 1e-6) return 0;
  return Math.min(300, (Math.exp(v * tc) - v * tc - 1) / v);
}
/** The longest crossing wait on the garage's street, from the traffic result. */
export function streetCrossWait(B: Block, r: Result, ped?: Set<string>): number {
  const cfg = garageCfg(B);
  if (!cfg) return 0;
  let w = 0;
  for (const id of cfg.segs) {
    const seg = B.byId.get(id);
    if (!seg || ped?.has(id)) continue; // a plaza: nothing to cross
    const v = r.net.arcs.filter((a) => a.seg === seg || a.seg.parent === seg).reduce((s, a) => s + (r.flow.get(a) ?? 0), 0);
    w = Math.max(w, crossWait(v, carriageOf(B, seg)));
  }
  return w;
}
