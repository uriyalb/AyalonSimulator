// The simplified block: 5 decision streets (4 around the block + Hissin), fixed arms to the outside,
// 6 junctions. Geometry comes from the GIS network.json; everything else from blocks/<id>/simple.json.
import { mkPoly, offset, type Poly, type Pt } from '../engine/geom';
import type { RawNetwork, RawLink } from '../engine/types';

export type StreetId = 'kg' | 'diz' | 'tar' | 'bz' | 'his';
export const STREETS: StreetId[] = ['diz', 'kg', 'bz', 'tar', 'his'];

export interface StreetCfg {
  name: string; rank: number; speed: number; row: number; median: number; bikeInMedian?: boolean;
  fwd: string; back: string; segments: [string, string, string[]][];
  /** existing tree lines (computed from the city's canopy layer): their planting strip is locked */
  trees?: { left: boolean; right: boolean; cover: { left: number; right: number } };
}
export interface ArmCfg { id: string; name: string; from: string; to: string; links: string[]; dir: 'two' | 'in' | 'out'; row: number }
export interface SimpleCfg {
  id: string; title: string; intro: string;
  streets: Record<StreetId, StreetCfg>;
  lev: { name: string; row: number; segment: [string, string, string[]] };
  arms: ArmCfg[];
  corners: Record<string, { phases: string[][] }>;
  gateCars: Record<string, number>;
  busLines: { name: string; path: string[]; perHour: number }[];
  peds: Record<StreetId, number>;
  bikes: { withLane: number; withoutLane: number };
  assumptions: { carOcc: number; busOcc: number; satFlow: number; cycle: number; elasticity: number };
  pois: { name: string; lonlat: [number, number] }[];
}

/** What a viewer can set for one street. fwd/back follow the street's A->B orientation. */
export interface StreetSet { fwd: number; back: number; busFwd: boolean; busBack: boolean; bike: boolean; parking: number }

export const W = { lane: 3.2, bus: 3.3, bike: 2.5, park: 2.1, minWalk: 1.5, plant: 1.5 };

export function usedWidth(c: StreetCfg, s: StreetSet): number {
  return (s.fwd + s.back) * W.lane + (+s.busFwd + +s.busBack) * W.bus + (s.bike && !c.bikeInMedian ? W.bike : 0) + s.parking * W.park + c.median
    + (c.trees?.left ? W.plant : 0) + (c.trees?.right ? W.plant : 0);
}
/** Sidewalk width on each side (what's left of the building-to-building width). */
export function sidewalk(c: StreetCfg, s: StreetSet): number { return (c.row - usedWidth(c, s)) / 2; }
export function fits(c: StreetCfg, s: StreetSet): boolean { return sidewalk(c, s) >= W.minWalk - 1e-6; }

export type StripKind = 'sidewalk' | 'lane' | 'bus' | 'bike' | 'parking' | 'median' | 'planting';
export interface Strip { kind: StripKind; width: number; dir?: 'fwd' | 'back' | 'both' }

/** Cross-section left->right looking along A->B (right-hand traffic: 'back' lanes on the left). */
export function strips(c: StreetCfg, s: StreetSet): Strip[] {
  const sw = Math.max(0.5, sidewalk(c, s));
  const out: Strip[] = [{ kind: 'sidewalk', width: sw }];
  if (c.trees?.left) out.push({ kind: 'planting', width: W.plant });
  if (s.parking >= 2) out.push({ kind: 'parking', width: W.park });
  if (s.busBack) out.push({ kind: 'bus', width: W.bus, dir: 'back' });
  for (let i = 0; i < s.back; i++) out.push({ kind: 'lane', width: W.lane, dir: 'back' });
  if (c.median > 0) {
    if (s.bike && c.bikeInMedian) { out.push({ kind: 'median', width: (c.median - W.bike) / 2 }, { kind: 'bike', width: W.bike, dir: 'both' }, { kind: 'median', width: (c.median - W.bike) / 2 }); }
    else out.push({ kind: 'median', width: c.median });
  }
  for (let i = 0; i < s.fwd; i++) out.push({ kind: 'lane', width: W.lane, dir: 'fwd' });
  if (s.busFwd) out.push({ kind: 'bus', width: W.bus, dir: 'fwd' });
  if (s.bike && !c.bikeInMedian) out.push({ kind: 'bike', width: W.bike, dir: 'both' });
  if (s.parking >= 1) out.push({ kind: 'parking', width: W.park });
  if (c.trees?.right) out.push({ kind: 'planting', width: W.plant });
  out.push({ kind: 'sidewalk', width: sw });
  return out;
}

/** Why a setting does not fit, in words. */
export function whyNot(c: StreetCfg, s: StreetSet): string {
  if (fits(c, s)) return '';
  return c.trees?.left || c.trees?.right ? 'אין מקום: המדרכה תרד מתחת ל-1.5 מ\' (וצריך להשאיר את שורת העצים)' : 'אין מקום: המדרכה תרד מתחת ל-1.5 מ\'';
}

// ---------------- geometry ----------------
export interface Seg {
  id: string; street: StreetId | 'lev' | 'arm'; arm?: ArmCfg; a: string; b: string; poly: Poly; len: number;
}
export interface Block {
  cfg: SimpleCfg; raw: RawNetwork; segs: Seg[]; nodes: Map<string, Pt>; gates: Set<string>;
  boundary: Pt[]; bySt: Record<StreetId, Seg[]>; lev: Seg; arms: Seg[];
}

function chain(raw: RawNetwork, from: string, to: string, ids: string[]): Pt[] {
  const links = ids.map((id) => raw.links.find((l) => l.id === id)).filter(Boolean) as RawLink[];
  const pts: Pt[] = [];
  let cur = from;
  const left = [...links];
  while (left.length) {
    const i = left.findIndex((l) => l.a === cur || l.b === cur);
    if (i < 0) throw new Error(`chain ${from}->${to} broken at ${cur}`);
    const l = left.splice(i, 1)[0];
    const p = l.a === cur ? l.pts : [...l.pts].reverse();
    pts.push(...(pts.length ? p.slice(1) : p));
    cur = l.a === cur ? l.b : l.a;
  }
  if (cur !== to) throw new Error(`chain ${from}->${to} ends at ${cur}`);
  return pts;
}

export function buildBlock(raw: RawNetwork, cfg0: SimpleCfg): Block {
  const cfg: SimpleCfg = JSON.parse(JSON.stringify(cfg0));
  const segs: Seg[] = [];
  const bySt = {} as Record<StreetId, Seg[]>;
  for (const st of Object.keys(cfg.streets) as StreetId[]) {
    bySt[st] = cfg.streets[st].segments.map(([a, b, ids], i) => {
      const poly = mkPoly(chain(raw, a, b, ids));
      const s: Seg = { id: `${st}${i}`, street: st, a, b, poly, len: poly.len };
      segs.push(s);
      return s;
    });
  }
  const [la, lb, lids] = cfg.lev.segment;
  const lp = mkPoly(chain(raw, la, lb, lids));
  const lev: Seg = { id: 'lev', street: 'lev', a: la, b: lb, poly: lp, len: lp.len };
  segs.push(lev);
  const arms = cfg.arms.map((arm) => { const p = mkPoly(chain(raw, arm.from, arm.to, arm.links)); const s: Seg = { id: arm.id, street: 'arm', arm, a: arm.from, b: arm.to, poly: p, len: p.len }; segs.push(s); return s; });
  const nodes = new Map<string, Pt>();
  for (const n of raw.nodes) nodes.set(n.id, n.p);
  // existing tree lines along each decision street: sample near each curb and test the canopy polygons
  const canopy = (raw.background as { canopy?: number[][] }).canopy ?? [];
  const polys = canopy.map((f) => { const o: Pt[] = []; for (let i = 0; i < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; });
  const boxes = polys.map((p) => [Math.min(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[0])), Math.max(...p.map((q) => q[1]))]);
  const inCanopy = (x: number, y: number) => polys.some((p, i) => { const b = boxes[i]; return x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3] && pip(p, x, y); });
  for (const st of Object.keys(cfg.streets) as StreetId[]) {
    const c = cfg.streets[st];
    if (c.trees) continue;
    const cover = { left: 0, right: 0 };
    for (const side of ['left', 'right'] as const) {
      let hit = 0, n = 0;
      for (const seg of bySt[st]) {
        const off = (side === 'left' ? 1 : -1) * (c.row / 2 - 3.0); // a little inside the kerb, where street trees stand
        const line = mkPoly(offset(seg.poly.pts, off));
        for (let d = 8; d < line.len - 8; d += 4) { const q = pointOn(line, d); n++; if (inCanopy(q[0], q[1])) hit++; }
      }
      cover[side] = n ? hit / n : 0;
    }
    c.trees = { left: cover.left >= 0.4, right: cover.right >= 0.4, cover };
  }
  const gates = new Set(cfg.arms.map((a) => a.to));
  return { cfg, raw, segs, nodes, gates, boundary: raw.boundary, bySt, lev, arms };
}

/** Polyline of a strip's centre, given its lateral offset from the street axis (left +). */
export function stripLine(seg: Seg, off: number): Pt[] { return offset(seg.poly.pts, off); }

export function stripOffsets(ss: Strip[]): number[] {
  const tot = ss.reduce((a, s) => a + s.width, 0);
  let acc = 0;
  return ss.map((s) => { const o = tot / 2 - acc - s.width / 2; acc += s.width; return o; });
}

/** Today's settings, from the city GIS layers (see config verify notes). */
export const TODAY: Record<StreetId, StreetSet> = {
  kg: { fwd: 1, back: 0, busFwd: false, busBack: true, bike: false, parking: 1 },
  diz: { fwd: 1, back: 1, busFwd: false, busBack: false, bike: true, parking: 1 },
  tar: { fwd: 1, back: 1, busFwd: false, busBack: false, bike: false, parking: 2 },
  bz: { fwd: 1, back: 1, busFwd: true, busBack: true, bike: true, parking: 0 },
  his: { fwd: 1, back: 0, busFwd: false, busBack: false, bike: false, parking: 2 },
};
export const cloneSet = (s: Record<StreetId, StreetSet>) => JSON.parse(JSON.stringify(s)) as Record<StreetId, StreetSet>;

/** Strips for any segment: decision streets from settings, arms and Lev Avraham fixed. */
export function stripsFor(B: Block, set: Record<StreetId, StreetSet>, seg: Seg, levOpen = false): Strip[] {
  if (seg.street === 'lev') {
    const r = B.cfg.lev.row;
    return levOpen ? [{ kind: 'sidewalk', width: (r - 5.3) / 2 }, { kind: 'lane', width: 3.2, dir: 'fwd' }, { kind: 'parking', width: 2.1 }, { kind: 'sidewalk', width: (r - 5.3) / 2 }]
      : [{ kind: 'sidewalk', width: r }];
  }
  if (seg.street === 'arm') {
    const a = seg.arm!, r = a.row, lanes: Strip[] = [];
    if (a.dir !== 'out') lanes.push({ kind: 'lane', width: 3.2, dir: 'back' });
    if (a.dir !== 'in') lanes.push({ kind: 'lane', width: 3.2, dir: 'fwd' });
    const sw = (r - lanes.length * 3.2) / 2;
    return [{ kind: 'sidewalk', width: sw }, ...lanes, { kind: 'sidewalk', width: sw }];
  }
  return strips(B.cfg.streets[seg.street], set[seg.street]);
}

function pip(poly: Pt[], x: number, y: number): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a[1] > y) !== (b[1] > y) && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
function pointOn(p: Poly, s: number): Pt {
  for (let i = 1; i < p.pts.length; i++) if (p.cum[i] >= s || i === p.pts.length - 1) {
    const t = (s - p.cum[i - 1]) / Math.max(1e-9, p.cum[i] - p.cum[i - 1]);
    return [p.pts[i - 1][0] + (p.pts[i][0] - p.pts[i - 1][0]) * t, p.pts[i - 1][1] + (p.pts[i][1] - p.pts[i - 1][1]) * t];
  }
  return p.pts[p.pts.length - 1];
}
/** Canopy centres (for drawing trees). */
export function treeDots(raw: RawNetwork): Pt[] {
  const canopy = (raw.background as { canopy?: number[][] }).canopy ?? [];
  return canopy.map((f) => { let x = 0, y = 0; const n = f.length / 2; for (let i = 0; i < f.length; i += 2) { x += f[i]; y += f[i + 1]; } return [x / n, y / n] as Pt; });
}
