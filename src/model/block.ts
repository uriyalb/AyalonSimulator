// A simplified block: up to 5 decision streets, inner streets with fixed directions (decided in question 2),
// fixed arms to the outside. Geometry comes from the GIS network.json; everything else from
// blocks/<id>/simple.json, so every block runs on the same code.
import { mkPoly, offset, distToPoly, type Poly, type Pt } from '../engine/geom';
import type { RawNetwork, RawLink } from '../engine/types';

export type StreetId = string;
export type Mode = 'fwd' | 'back' | 'two' | 'none';

export interface StreetCfg {
  name: string; rank: number; speed: number; row: number; median: number; bikeInMedian?: boolean;
  fwd: string; back: string; segments: [string, string, string[]][];
  today: StreetSet; boundary?: boolean; minWalk?: number; verify?: string;
  /** existing tree lines (computed from the city's canopy layer): their planting strip is locked */
  trees?: { left: boolean; right: boolean; cover: { left: number; right: number } };
  /** a light-rail line that can run along this street (two tracks in the middle) */
  lrt?: LrtCfg;
}
/** Light rail along a street. Station position from the city GIS layer of the line's stations. */
export interface LrtCfg {
  name: string; color: string; path: string[]; trackW: number; vehCap: number; vehLen: number;
  headway: number; headways: [number, number];
  /** riders on board passing the block per direction at the reference headway, peak hour */
  load: { fwd: number; back: number };
  /** boardings and alightings at the station (both directions together) at the reference headway */
  onOff: { on: number; off: number };
  elasticity: number; dwell: number;
  station: { name: string; lonlat: [number, number]; len: number; platform: number; cross?: StreetId; seg?: string; s?: number; p?: Pt };
  verify?: string;
}
export interface ArmCfg { id: string; name: string; from: string; to: string; links: string[]; dir: 'two' | 'in' | 'out'; row: number }
/** Inner street (not a question-1 decision): fixed direction, decided per piece in question 2. */
export interface InnerCfg { id: string; name: string; row: number; minWalk?: number; rank?: number; dir: Mode; segments: [string, string, string[]][] }
/** Question-2 decision point: one or more segments (by id) that share a direction. */
export interface PointCfg { id: string; name: string; segs: string[]; today: Mode }
export interface SimpleCfg {
  id: string; name: string; title: string; intro: string; card?: string;
  streets: Record<StreetId, StreetCfg>;
  inner: InnerCfg[];
  points: PointCfg[];
  blockCorners: string[];
  garden: { name: string; near?: Pt; nearLonLat?: [number, number] };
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
export interface StreetSet {
  fwd: number; back: number; busFwd: boolean; busBack: boolean; bike: boolean; parking: number;
  /** light rail on (only for streets with an lrt config) and its headway in minutes */
  lrt?: boolean; lrtHeadway?: number;
  /** the carriageway left->right as the viewer arranged it (order and widths); sidewalks and trees excluded */
  layout?: Strip[];
}

export const W = { lane: 3.2, bus: 3.3, bike: 2.5, park: 2.1, minWalk: 1.5, plant: 1.5 };
/** Width limits a viewer can drag a strip to (metres). */
export const LIMITS: Partial<Record<StripKind, [number, number]>> = { lane: [2.8, 3.5], bus: [3.0, 3.5], bike: [1.5, 3.5], parking: [2.0, 2.5] };
/** Strips that stay where they are (the median, the tracks, the platform). */
export const FIXED: StripKind[] = ['median', 'lrt', 'platform', 'planting', 'sidewalk'];

export type StripKind = 'sidewalk' | 'lane' | 'bus' | 'bike' | 'parking' | 'median' | 'planting' | 'lrt' | 'platform' | 'ramp';
export interface Strip { kind: StripKind; width: number; dir?: 'fwd' | 'back' | 'both' }

/** The carriageway as the settings would lay it out by default, left->right looking along A->B. */
function defaultCarriage(c: StreetCfg, s: StreetSet): Strip[] {
  const out: Strip[] = [];
  if (s.parking >= 2) out.push({ kind: 'parking', width: W.park });
  if (s.busBack) out.push({ kind: 'bus', width: W.bus, dir: 'back' });
  for (let i = 0; i < s.back; i++) out.push({ kind: 'lane', width: W.lane, dir: 'back' });
  if (c.median > 0) {
    if (s.bike && c.bikeInMedian) out.push({ kind: 'median', width: (c.median - W.bike) / 2 }, { kind: 'bike', width: W.bike, dir: 'both' }, { kind: 'median', width: (c.median - W.bike) / 2 });
    else out.push({ kind: 'median', width: c.median });
  }
  if (s.lrt && c.lrt) out.push({ kind: 'lrt', width: c.lrt.trackW, dir: 'back' }, { kind: 'lrt', width: c.lrt.trackW, dir: 'fwd' });
  for (let i = 0; i < s.fwd; i++) out.push({ kind: 'lane', width: W.lane, dir: 'fwd' });
  if (s.busFwd) out.push({ kind: 'bus', width: W.bus, dir: 'fwd' });
  if (s.bike && !c.bikeInMedian) out.push({ kind: 'bike', width: W.bike, dir: 'both' });
  if (s.parking >= 1) out.push({ kind: 'parking', width: W.park });
  return out;
}
const skey = (x: Strip) => `${x.kind}:${x.dir ?? ''}`;

/** The carriageway: the viewer's arrangement where they made one, reconciled with the current settings
 * (strips that were removed disappear, new ones go where they would go by default). */
export function carriage(c: StreetCfg, s: StreetSet): Strip[] {
  const def = defaultCarriage(c, s);
  if (!s.layout) return def;
  const used = def.map(() => false), out: { st: Strip; i: number }[] = [];
  for (const x of s.layout) {
    const i = def.findIndex((p, k) => !used[k] && skey(p) === skey(x));
    if (i < 0) continue;
    used[i] = true;
    out.push({ st: { ...def[i], width: FIXED.includes(def[i].kind) ? def[i].width : x.width }, i });
  }
  def.forEach((p, i) => {
    if (used[i]) return;
    // after the strip that precedes it by default, else at the start
    let at = 0;
    for (let k = out.length - 1; k >= 0; k--) if (out[k].i < i) { at = k + 1; break; }
    out.splice(at, 0, { st: { ...p }, i });
  });
  return out.map((x) => x.st);
}
const sumW = (ss: Strip[]) => ss.reduce((a, x) => a + x.width, 0);

export function usedWidth(c: StreetCfg, s: StreetSet): number {
  return sumW(carriage(c, s)) + (c.trees?.left ? W.plant : 0) + (c.trees?.right ? W.plant : 0);
}
/** Sidewalk width on each side (what's left of the building-to-building width), away from the station. */
export function sidewalk(c: StreetCfg, s: StreetSet): number { return (c.row - usedWidth(c, s)) / 2; }
/** Platform width where the station is (0 when the light rail is off). */
export const platformW = (c: StreetCfg, s: StreetSet) => (s.lrt && c.lrt ? c.lrt.station.platform : 0);
/** Fits if the sidewalk stays at least 1.5 m everywhere, the station segment included. */
export function fits(c: StreetCfg, s: StreetSet): boolean { return sidewalk(c, s) - platformW(c, s) / 2 >= W.minWalk - 1e-6; }

/** Mean width of the car lanes in a direction (for the lane-width factor). */
export function laneWidth(c: StreetCfg, s: StreetSet, dir: 'fwd' | 'back'): number {
  const ls = carriage(c, s).filter((x) => x.kind === 'lane' && x.dir === dir);
  return ls.length ? sumW(ls) / ls.length : W.lane;
}
/** HCM lane-width adjustment, relative to the city's standard 3.2 m lane (so today's lanes give 1). */
export function widthFactor(w: number): number {
  const f = (x: number) => 1 + (x - 3.6) / 9;
  return Math.max(0.9, Math.min(1.05, f(w) / f(W.lane)));
}
/** A kerbside bus lane next to parking (or a parking lane between it and the traffic) is slowed by manoeuvres. */
export function busBesideParking(c: StreetCfg, s: StreetSet, dir: 'fwd' | 'back'): boolean {
  const ss = carriage(c, s), i = ss.findIndex((x) => x.kind === 'bus' && x.dir === dir);
  return i >= 0 && (ss[i - 1]?.kind === 'parking' || ss[i + 1]?.kind === 'parking');
}

/** Cross-section left->right looking along A->B (right-hand traffic: 'back' lanes on the left). */
export function strips(c: StreetCfg, s: StreetSet, platform = 0): Strip[] {
  const car = carriage(c, s);
  if (platform > 0) {
    const i = car.findIndex((x) => x.kind === 'lrt');
    if (i >= 0) car.splice(i + 1, 0, { kind: 'platform', width: platform });
  }
  const sw = Math.max(0.5, sidewalk(c, s) - platform / 2);
  const out: Strip[] = [{ kind: 'sidewalk', width: sw }];
  if (c.trees?.left) out.push({ kind: 'planting', width: W.plant });
  out.push(...car);
  if (c.trees?.right) out.push({ kind: 'planting', width: W.plant });
  out.push({ kind: 'sidewalk', width: sw });
  return out;
}

/** Why a setting does not fit, in words. */
export function whyNot(c: StreetCfg, s: StreetSet): string {
  if (fits(c, s)) return '';
  if (s.lrt && c.lrt) return `אין מקום: ליד התחנה המדרכה תרד מתחת ל-1.5 מ'`;
  return c.trees?.left || c.trees?.right ? 'אין מקום: המדרכה תרד מתחת ל-1.5 מ\' (וצריך להשאיר את שורת העצים)' : 'אין מקום: המדרכה תרד מתחת ל-1.5 מ\'';
}

/** lon/lat to the block's local metres. */
export function toLocal(raw: RawNetwork, ll: [number, number]): Pt {
  const [lon0, lat0] = raw.origin;
  return [(ll[0] - lon0) * Math.cos((lat0 * Math.PI) / 180) * 111320, (ll[1] - lat0) * 110574];
}

// ---------------- geometry ----------------
export interface Seg {
  /** street id for decision streets, 'inner' or 'arm' otherwise */
  id: string; street: StreetId; arm?: ArmCfg; inner?: InnerCfg; a: string; b: string; poly: Poly; len: number;
  /** garage access pieces (street 'garage'): the street segment they leave from, and their priority */
  parent?: Seg; rank?: number;
}
/** Garden footways from OSM, in local metres. */
export interface Footways { nodes: Pt[]; ways: number[][] }
export interface Block {
  footways?: Footways;
  cfg: SimpleCfg; raw: RawNetwork; segs: Seg[]; nodes: Map<string, Pt>; gates: Set<string>;
  boundary: Pt[]; bySt: Record<StreetId, Seg[]>; inners: Seg[]; arms: Seg[]; byId: Map<string, Seg>;
  streets: StreetId[]; today: Record<StreetId, StreetSet>;
}
export const isInner = (s: Seg) => s.street === 'inner';
export const isArm = (s: Seg) => s.street === 'arm';
export const isGarage = (s: Seg) => s.street === 'garage';
export const isStreet = (s: Seg) => !isInner(s) && !isArm(s) && !isGarage(s);
export function segName(B: Block, s: Seg): string { return isGarage(s) ? 'חניון' : isArm(s) ? s.arm!.name : isInner(s) ? s.inner!.name : B.cfg.streets[s.street].name; }
export function segRank(B: Block, s: Seg): number { return isGarage(s) ? s.rank ?? 0.5 : isArm(s) ? 3 : isInner(s) ? s.inner!.rank ?? 1 : B.cfg.streets[s.street].rank; }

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

export function buildBlock(raw: RawNetwork, cfg0: SimpleCfg, footways?: Footways): Block {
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
  const inners: Seg[] = [];
  for (const inn of cfg.inner ?? []) inn.segments.forEach(([a, b, ids], i) => {
    const poly = mkPoly(chain(raw, a, b, ids));
    const sg: Seg = { id: `${inn.id}${i}`, street: 'inner', inner: inn, a, b, poly, len: poly.len };
    segs.push(sg); inners.push(sg);
  });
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
  const byId = new Map(segs.map((x) => [x.id, x]));
  const streets = Object.keys(cfg.streets);
  const today = Object.fromEntries(streets.map((k) => [k, { ...cfg.streets[k].today }]));
  // the block outline follows the surrounding streets (they can bend), corner to corner
  const ring = segs.filter((x) => isStreet(x) && cfg.streets[x.street].boundary);
  const outline: Pt[] = [];
  let cur = cfg.blockCorners?.[0];
  const used = new Set<Seg>();
  while (cur && ring.length && used.size < ring.length) {
    const nx = ring.find((x) => !used.has(x) && (x.a === cur || x.b === cur));
    if (!nx) break;
    used.add(nx);
    const pts = nx.a === cur ? nx.poly.pts : [...nx.poly.pts].reverse();
    outline.push(...(outline.length ? pts.slice(1) : pts));
    cur = nx.a === cur ? nx.b : nx.a;
  }
  const boundary = outline.length > 3 && used.size === ring.length ? outline : raw.boundary;
  // light-rail stations: the street segment and position nearest to the GIS point
  for (const st of Object.keys(cfg.streets)) {
    const L = cfg.streets[st].lrt;
    if (!L) continue;
    const p = toLocal(raw, L.station.lonlat);
    let best = { d: Infinity, s: 0, seg: '' };
    for (const sg of bySt[st]) { const r = distToPoly(sg.poly, p[0], p[1]); if (r.d < best.d) best = { d: r.d, s: r.s, seg: sg.id }; }
    L.station.seg = best.seg; L.station.s = best.s; L.station.p = p;
  }
  return { cfg, raw, segs, nodes, gates, boundary, bySt, inners, arms, byId, streets, today, footways };
}

/** Polyline of a strip's centre, given its lateral offset from the street axis (left +). */
export function stripLine(seg: Seg, off: number): Pt[] { return offset(seg.poly.pts, off); }

export function stripOffsets(ss: Strip[]): number[] {
  const tot = ss.reduce((a, s) => a + s.width, 0);
  let acc = 0;
  return ss.map((s) => { const o = tot / 2 - acc - s.width / 2; acc += s.width; return o; });
}

export const cloneSet = (s: Record<StreetId, StreetSet>) => JSON.parse(JSON.stringify(s)) as Record<StreetId, StreetSet>;

/** Cross-section of an inner street piece for a direction mode (parking on as many sides as fit). */
export function innerStrips(row: number, minWalk: number, mode: Mode, sides?: number): Strip[] {
  if (mode === 'none') return [{ kind: 'sidewalk', width: row }];
  const lanes: Strip[] = mode === 'two' ? [{ kind: 'lane', width: 2.9, dir: 'back' }, { kind: 'lane', width: 2.9, dir: 'fwd' }] : [{ kind: 'lane', width: 3.2, dir: mode }];
  const lw = lanes.reduce((a, x) => a + x.width, 0);
  const n = sides ?? Math.max(0, Math.min(2, Math.floor((row - 2 * minWalk - lw) / W.park + 1e-6)));
  const sw = (row - lw - n * W.park) / 2;
  const P: Strip = { kind: 'parking', width: W.park };
  return [{ kind: 'sidewalk', width: sw }, ...(n >= 2 ? [P] : []), ...lanes, ...(n >= 1 ? [P] : []), { kind: 'sidewalk', width: sw }];
}

/** Streets whose light rail is on and runs through both ends of a segment. */
export function lrtOn(B: Block, set: Record<StreetId, StreetSet>, a: string, b: string): StreetCfg | null {
  for (const st of B.streets) {
    const c = B.cfg.streets[st];
    if (!c.lrt || !set[st]?.lrt) continue;
    const i = c.lrt.path.indexOf(a), j = c.lrt.path.indexOf(b);
    if (i >= 0 && j >= 0 && Math.abs(i - j) === 1) return c;
  }
  return null;
}

/** Strips for any segment: decision streets from settings, inner streets and arms fixed. */
export function stripsFor(B: Block, set: Record<StreetId, StreetSet>, seg: Seg, innerMode?: Mode): Strip[] {
  if (isInner(seg)) { const c = seg.inner!; return innerStrips(c.row, c.minWalk ?? 1.8, innerMode ?? c.dir); }
  if (isArm(seg)) {
    const a = seg.arm!, r = a.row, lanes: Strip[] = [];
    if (a.dir !== 'out') lanes.push({ kind: 'lane', width: 3.2, dir: 'back' });
    const L = lrtOn(B, set, a.from, a.to);
    if (L) lanes.push({ kind: 'lrt', width: L.lrt!.trackW, dir: 'back' }, { kind: 'lrt', width: L.lrt!.trackW, dir: 'fwd' });
    if (a.dir !== 'in') lanes.push({ kind: 'lane', width: 3.2, dir: 'fwd' });
    const sw = Math.max(1, (r - lanes.reduce((x, s) => x + s.width, 0)) / 2);
    return [{ kind: 'sidewalk', width: sw }, ...lanes, { kind: 'sidewalk', width: sw }];
  }
  const c = B.cfg.streets[seg.street], s = set[seg.street];
  return strips(c, s, s.lrt && c.lrt?.station.seg === seg.id ? c.lrt.station.platform : 0);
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
