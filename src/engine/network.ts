// Builds the simulation model (lanes, junction movements, conflicts, signals, pedestrian graph)
// from the generated network.json, the block config and a scenario.
import { Pt, Poly, mkPoly, at, offset, cut, reverse, bezier, polysIntersect, turnAngle, bearing, angDiff, distToPoly } from './geom';
import type { RawNetwork, RawLink, BlockConfig, ScenarioDef, Strip, StreetConfig, TemplateStrip, DemandParams, SignalPlan } from './types';

export type Kind = 'general' | 'bus' | 'bike';
export type Turn = 'L' | 'T' | 'R';

export interface MNode {
  id: string; p: Pt; gate: boolean; name?: string;
  arms: Arm[]; signal?: SignalRT; corners: PedNode[];
  gatePed: PedNode[]; // sidewalk ends at a gate
}
export interface Arm {
  node: MNode; link: MLink; atA: boolean; angle: number; bearing: number; setback: number;
  inLanes: Lane[]; outLanes: Lane[]; crosswalk?: PedEdge; pedOnly: boolean;
}
export interface Side { walk: number; eff: number; off: number; trees: number; cafe: number; biz: number }
export interface MLink {
  id: string; name: string; rank: number; speed: number; a: MNode; b: MNode; poly: Poly; strips: Strip[];
  rowWidth: number; curb: [number, number]; // lateral offsets (left +) of the two curbs
  side: { left?: Side; right?: Side }; lanes: Lane[]; raw: RawLink; street: StreetConfig;
  hasParking: { left: boolean; right: boolean };
}
export interface Lane {
  id: string; link: MLink; dir: 'ab' | 'ba'; kind: Kind; width: number; idx: number; n: number;
  poly: Poly; from: MNode; to: MNode; veh: Veh[]; moves: Movement[]; off: number;
  vmax: number; // m/s desired speed on this lane
  curbSide: boolean; // rightmost lane in travel direction
  parkingRight: boolean; // a parking/loading strip on the right of this lane (deliveries pull in)
}
export interface Movement {
  id: string; node: MNode; from: Lane; to: Lane; poly: Poly; turn: Turn; inArm: Arm; outArm: Arm;
  conflicts: Movement[]; crosswalks: PedEdge[]; veh: Veh[]; bike: boolean;
  cwPos: Map<PedEdge, number>; // arc length along each crosswalk where this movement crosses it
}
export interface Veh {
  id: number; cls: 'car' | 'bus' | 'delivery' | 'bike'; len: number; v: number; s: number; a: number;
  lane: Lane | null; mv: Movement | null; route: DLink[]; ri: number; next: Movement | null;
  v0: number; T: number; amax: number; b: number; s0: number;
  committed: boolean; waitT: number; born: number; free: number; persons: number;
  stops: { s: number; dir: DLink; dwell: number; kind: 'bus' | 'delivery' }[]; dwell: number;
  lat: number; latV: number; stoppedT: number; dest: MNode; lcT: number; queueT: number; pedOnly?: boolean;
  dead?: boolean;
}
export interface DLink { id: string; link: MLink; dir: 'ab' | 'ba'; from: MNode; to: MNode; motor: Lane[]; bike: Lane[]; len: number; out: Map<DLink, Movement[]>; tt: number; ttFree: number }

// ---------- pedestrians ----------
export interface PedNode { id: number; p: Pt; edges: PedEdge[]; gate?: boolean; node?: MNode; corner?: boolean }
export interface PedEdge {
  id: number; a: PedNode; b: PedNode; poly: Poly; eff: number; kind: 'sidewalk' | 'crosswalk' | 'link' | 'plaza';
  link?: MLink; side?: 'left' | 'right'; arm?: Arm; peds: Set<unknown>; area: number;
}

export interface SignalRT {
  node: MNode; cycle: number; offset: number; phases: { arms: Arm[]; green: number; start: number }[];
  yellow: number; allRed: number;
  ped: Map<PedEdge, { green: Uint8Array; remain: Float32Array }>;
  adaptive: boolean;            // 'auto' plans re-split green every cycle from measured demand
  arrivals: Map<Arm, number>;   // vehicles that arrived on each approach during the current cycle
  lastCycle: number;
  minGreen: number[];
}

export interface Model {
  nodes: MNode[]; links: MLink[]; lanes: Lane[]; dlinks: DLink[]; moves: Movement[];
  pedNodes: PedNode[]; pedEdges: PedEdge[]; byId: Map<string, MNode>; linkById: Map<string, MLink>;
  scenario: ScenarioDef; cfg: BlockConfig; raw: RawNetwork; warnings: string[];
}

const SIDEWALKISH = new Set(['sidewalk', 'planting', 'plaza']);
const MOTOR = new Set(['lane', 'busLane']);

// ---------- strips resolution ----------
export function legalDir(l: RawLink, st: ScenarioDef, cfg: BlockConfig): 'ab' | 'ba' | 'two' | 'none' {
  const lo = st.links?.[l.id]?.oneway ?? cfg.linkOverrides?.[l.id]?.oneway;
  if (lo) return lo;
  let d: 'ab' | 'ba' | 'two' | 'none' = l.kivun === 1 ? 'ab' : l.kivun === 2 ? 'ba' : l.kivun === 3 ? 'none' : 'two';
  const so = st.streets?.[l.name]?.oneway;
  if (so === 'reverse') d = d === 'ab' ? 'ba' : d === 'ba' ? 'ab' : d;
  else if (so) d = so;
  return d;
}

export function linkBearing(l: RawLink): number {
  const a = l.pts[0], b = l.pts[l.pts.length - 1];
  return bearing(b[0] - a[0], b[1] - a[1]);
}

/** Resolve a street template into strips in the link's a->b orientation. */
export function templateToStrips(tpl: TemplateStrip[], fwdIsAB: boolean): Strip[] {
  const map = (d?: 'fwd' | 'back' | 'both'): Strip['dir'] => (d === 'both' ? 'both' : d === 'fwd' ? (fwdIsAB ? 'ab' : 'ba') : d === 'back' ? (fwdIsAB ? 'ba' : 'ab') : undefined);
  const out = tpl.map((t) => ({ type: t.type, width: t.width, dir: map(t.dir) }));
  return fwdIsAB ? out : out.reverse();
}

export function resolveStrips(l: RawLink, cfg: BlockConfig, sc: ScenarioDef): Strip[] {
  const explicit = sc.links?.[l.id]?.strips ?? cfg.linkOverrides?.[l.id]?.strips;
  const legal = legalDir(l, sc, cfg);
  let strips: Strip[];
  if (explicit) strips = explicit.map((s) => ({ ...s }));
  else {
    const street = cfg.streets[l.name] ?? defaultStreet(l);
    const tpl = sc.streets?.[l.name]?.template ?? street.template;
    const twoWayTpl = tpl.some((t) => t.dir === 'back');
    let fwdIsAB: boolean;
    if (legal === 'ab') fwdIsAB = true;
    else if (legal === 'ba') fwdIsAB = false;
    else fwdIsAB = street.refBearing === undefined ? true : angDiff(linkBearing(l), street.refBearing) <= 90;
    strips = templateToStrips(tpl, fwdIsAB);
    if (legal === 'two' && !twoWayTpl) {
      // one-way template on a two-way link: split lanes between directions
      const lanes = strips.filter((s) => s.type === 'lane');
      lanes.forEach((s, i) => { if (i < lanes.length / 2 || lanes.length === 1) s.dir = lanes.length === 1 ? 'ab' : 'ba'; else s.dir = 'ab'; });
      if (lanes.length === 1) strips.splice(strips.indexOf(lanes[0]), 0, { type: 'lane', width: 3, dir: 'ba' });
    }
  }
  if (!explicit) {
    if (legal === 'ab' || legal === 'ba') for (const s of strips) if (MOTOR.has(s.type)) s.dir = legal;
  }
  if (legal === 'none') for (const s of strips) if (MOTOR.has(s.type) || s.type === 'parking' || s.type === 'loading') { s.type = 'plaza'; delete s.dir; }
  return strips;
}

function defaultStreet(l: RawLink): StreetConfig {
  const one = l.kivun === 1 || l.kivun === 2;
  return {
    rank: 1, speed: 30,
    template: one
      ? [{ type: 'sidewalk', width: 3 }, { type: 'parking', width: 2 }, { type: 'lane', width: 3.4, dir: 'fwd' }, { type: 'sidewalk', width: 3 }]
      : [{ type: 'sidewalk', width: 3 }, { type: 'lane', width: 3.2, dir: 'back' }, { type: 'lane', width: 3.2, dir: 'fwd' }, { type: 'sidewalk', width: 3 }],
  };
}

// ---------- model ----------
export function buildModel(raw: RawNetwork, cfg: BlockConfig, sc: ScenarioDef, dem: DemandParams): Model {
  const warnings: string[] = [];
  const excluded = new Set(cfg.exclude);
  const rawLinks = raw.links.filter((l) => !excluded.has(l.id));
  const deg = new Map<string, number>();
  for (const l of rawLinks) { deg.set(l.a, (deg.get(l.a) ?? 0) + 1); deg.set(l.b, (deg.get(l.b) ?? 0) + 1); }
  const nodes: MNode[] = raw.nodes.filter((n) => deg.has(n.id)).map((n) => ({ id: n.id, p: n.p, gate: n.gate || deg.get(n.id) === 1, arms: [], corners: [], gatePed: [] }));
  const byId = new Map(nodes.map((n) => [n.id, n]));

  // links with strips
  const links: MLink[] = rawLinks.map((r) => {
    const street = cfg.streets[r.name] ?? defaultStreet(r);
    const strips = resolveStrips(r, cfg, sc);
    const row = strips.reduce((s, x) => s + x.width, 0);
    // curbs: first / last strips that are not sidewalk-ish
    let left = 0, i = 0;
    while (i < strips.length && SIDEWALKISH.has(strips[i].type)) left += strips[i++].width;
    let right = 0, j = strips.length - 1;
    while (j >= 0 && j >= i && SIDEWALKISH.has(strips[j].type)) right += strips[j--].width;
    const pedOnly = i > j;
    const mk = (walkStrips: Strip[], from: number, which: 'left' | 'right'): Side | undefined => {
      const walk = walkStrips.filter((s) => s.type !== 'planting').reduce((a, s) => a + s.width, 0);
      if (walk <= 0) return undefined;
      const planting = walkStrips.some((s) => s.type === 'planting');
      const trees = r.trees[which];
      const biz = r.businesses[which];
      const cafe = biz >= 3 ? (street.cafe ?? 0) * dem.cafe : 0;
      const eff = Math.max(0.6, walk - (trees > 0 && !planting ? 0.9 : 0) - cafe - 0.5 - 0.3);
      // centre of walkable part, lateral offset (left +)
      return { walk, eff, off: from, trees, cafe, biz };
    };
    const half = row / 2;
    const l: MLink = {
      id: r.id, name: r.name, rank: street.rank, speed: sc.streets?.[r.name]?.speed ?? street.speed, a: byId.get(r.a)!, b: byId.get(r.b)!, poly: mkPoly(r.pts),
      strips, rowWidth: row, curb: [half - left, -(half - right)], side: {}, lanes: [], raw: r, street,
      hasParking: { left: false, right: false },
    };
    if (pedOnly) {
      l.side.left = { walk: row, eff: Math.max(0.6, row - 0.8 - (r.trees.left + r.trees.right > 0 ? 0.9 : 0)), off: 0, trees: r.trees.left + r.trees.right, cafe: 0, biz: r.businesses.left + r.businesses.right };
    } else {
      l.side.left = mk(strips.slice(0, i), half - left / 2, 'left');
      l.side.right = mk(strips.slice(j + 1), -(half - right / 2), 'right');
    }
    // parking adjacency per side (first motor-ish strip next to the curb)
    l.hasParking.left = ['parking', 'loading'].includes(strips[i]?.type ?? '');
    l.hasParking.right = ['parking', 'loading'].includes(strips[j]?.type ?? '');
    return l;
  });
  const linkById = new Map(links.map((l) => [l.id, l]));

  // arms
  for (const l of links) {
    for (const atA of [true, false]) {
      const node = atA ? l.a : l.b;
      const q = atA ? at(l.poly, Math.min(8, l.poly.len / 2)) : at(l.poly, l.poly.len - Math.min(8, l.poly.len / 2));
      const p = node.p;
      const dx = q.x - p[0], dy = q.y - p[1];
      const pedOnly = !l.strips.some((s) => MOTOR.has(s.type) || s.type === 'bikeLane');
      node.arms.push({ node, link: l, atA, angle: Math.atan2(dy, dx), bearing: bearing(dx, dy), setback: 0, inLanes: [], outLanes: [], pedOnly });
    }
  }
  for (const n of nodes) n.arms.sort((x, y) => x.angle - y.angle); // CCW order

  // setbacks
  const curbHalf = (l: MLink) => Math.max(Math.abs(l.curb[0]), Math.abs(l.curb[1]));
  for (const n of nodes) {
    for (const arm of n.arms) {
      if (n.gate) { arm.setback = 0; continue; }
      // clear the carriageway of the crossing streets (not the opposite arm of the same street)
      const crossing = n.arms.filter((x) => x !== arm && !x.pedOnly && angDiff(x.bearing, arm.bearing) > 25 && angDiff(x.bearing, arm.bearing) < 155);
      const other = Math.max(0, ...crossing.map((x) => curbHalf(x.link)));
      arm.setback = Math.min(20, Math.max(3.5, other + 2.5));
    }
  }
  // make sure links keep a usable length
  for (const l of links) {
    const aa = l.a.arms.find((x) => x.link === l && x.atA)!, bb = l.b.arms.find((x) => x.link === l && !x.atA)!;
    const tot = aa.setback + bb.setback, maxTot = l.poly.len - 6;
    if (tot > maxTot && tot > 0) { const k = Math.max(0.2, maxTot / tot); aa.setback *= k; bb.setback *= k; }
  }
  const armOf = (n: MNode, l: MLink) => n.arms.find((x) => x.link === l && (x.atA ? l.a === n : l.b === n))!;

  // lanes
  const lanes: Lane[] = [];
  for (const l of links) {
    const half = l.rowWidth / 2;
    let acc = 0;
    const tmp: { s: Strip; off: number; si: number }[] = [];
    l.strips.forEach((s, si) => { tmp.push({ s, off: half - (acc + s.width / 2), si }); acc += s.width; });
    const sbA = armOf(l.a, l).setback, sbB = armOf(l.b, l).setback;
    const vmaxBase = l.speed / 3.6;
    const addLane = (s: Strip, off: number, dir: 'ab' | 'ba', kind: Kind, width: number, si: number) => {
      const base = offset(l.poly.pts, off);
      const bp = mkPoly(base);
      const pts = cut(bp, sbA, bp.len - sbB);
      const poly = mkPoly(dir === 'ab' ? pts : reverse(pts));
      // lane-width speed effect (narrow lanes are driven slower)
      const wf = kind === 'bike' ? 1 : width < 2.75 ? 0.8 : width < 3.0 ? 0.9 : 1;
      const right = dir === 'ab' ? l.strips[si + 1] : l.strips[si - 1];
      lanes.push({
        id: `${l.id}:${dir}:${si}`, link: l, dir, kind, width, idx: 0, n: 0, poly, from: dir === 'ab' ? l.a : l.b, to: dir === 'ab' ? l.b : l.a,
        veh: [], moves: [], off, vmax: kind === 'bike' ? 5 : vmaxBase * wf, curbSide: false,
        parkingRight: !!right && (right.type === 'parking' || right.type === 'loading'),
      });
    };
    for (const { s, off, si } of tmp) {
      if (s.type === 'lane' || s.type === 'busLane') {
        const kind: Kind = s.type === 'busLane' ? 'bus' : 'general';
        if (s.dir === 'both') { addLane(s, off + s.width / 4, 'ba', kind, s.width / 2, si); addLane(s, off - s.width / 4, 'ab', kind, s.width / 2, si); }
        else addLane(s, off, s.dir ?? 'ab', kind, s.width, si);
      } else if (s.type === 'bikeLane') {
        if (s.dir === 'both' || !s.dir) { addLane(s, off + s.width / 4, 'ba', 'bike', s.width / 2, si); addLane(s, off - s.width / 4, 'ab', 'bike', s.width / 2, si); }
        else addLane(s, off, s.dir, 'bike', s.width, si);
      }
    }
  }
  // lane indices (left to right in travel direction) and link membership
  const dlinks: DLink[] = [];
  for (const l of links) {
    for (const dir of ['ab', 'ba'] as const) {
      const ls = lanes.filter((x) => x.link === l && x.dir === dir);
      // left in travel direction: for ab larger offset is left; for ba smaller offset is left
      ls.sort((x, y) => (dir === 'ab' ? y.off - x.off : x.off - y.off));
      const motor = ls.filter((x) => x.kind !== 'bike');
      motor.forEach((x, i) => { x.idx = i; x.n = motor.length; x.curbSide = i === motor.length - 1; });
      const bike = ls.filter((x) => x.kind === 'bike');
      bike.forEach((x, i) => { x.idx = i; x.n = bike.length; });
      l.lanes.push(...ls);
      if (ls.length) {
        const from = dir === 'ab' ? l.a : l.b, to = dir === 'ab' ? l.b : l.a;
        const len = ls[0].poly.len;
        dlinks.push({ id: `${l.id}:${dir}`, link: l, dir, from, to, motor, bike, len, out: new Map(), tt: len / (l.speed / 3.6), ttFree: len / (l.speed / 3.6) });
        armOf(to, l).inLanes.push(...ls);
        armOf(from, l).outLanes.push(...ls);
      }
    }
  }
  const dlOf = (lane: Lane) => dlinks.find((d) => d.link === lane.link && d.dir === lane.dir)!;
  const laneDl = new Map<Lane, DLink>();
  for (const ln of lanes) laneDl.set(ln, dlOf(ln));

  // pedestrian graph (needed before movements, which reference crosswalks)
  const pedNodes: PedNode[] = [], pedEdges: PedEdge[] = [];
  const pn = (p: Pt, extra: Partial<PedNode> = {}): PedNode => { const x: PedNode = { id: pedNodes.length, p, edges: [], ...extra }; pedNodes.push(x); return x; };
  const pe = (a: PedNode, b: PedNode, pts: Pt[], eff: number, kind: PedEdge['kind'], extra: Partial<PedEdge> = {}): PedEdge => {
    const poly = mkPoly(pts);
    const e: PedEdge = { id: pedEdges.length, a, b, poly, eff, kind, peds: new Set(), area: Math.max(1, poly.len * eff), ...extra };
    pedEdges.push(e); a.edges.push(e); b.edges.push(e); return e;
  };
  // sidewalk end points per (link, side, end)
  const swEnd = new Map<string, Pt>();
  const swPts = new Map<string, Pt[]>();
  for (const l of links) {
    const sbA = armOf(l.a, l).setback, sbB = armOf(l.b, l).setback;
    for (const side of ['left', 'right'] as const) {
      const sd = l.side[side];
      if (!sd) continue;
      const base = mkPoly(offset(l.poly.pts, sd.off));
      const trimA = l.a.gate ? 0 : Math.max(0, sbA - 2.5), trimB = l.b.gate ? 0 : Math.max(0, sbB - 2.5);
      const pts = cut(base, trimA, base.len - trimB);
      swPts.set(`${l.id}:${side}`, pts);
      swEnd.set(`${l.id}:${side}:a`, pts[0]);
      swEnd.set(`${l.id}:${side}:b`, pts[pts.length - 1]);
    }
  }
  // corners: per node between arm i (left side, outward) and arm i+1 (right side)
  // link side seen from an arm: outward left = link-left if node is a, else link-right
  const sideOf = (arm: Arm, which: 'left' | 'right'): 'left' | 'right' => (arm.atA ? which : which === 'left' ? 'right' : 'left');
  const cornerOf = new Map<string, PedNode>(); // `${link}:${side}:${end}` -> ped node
  const midOf = new Map<Arm, PedNode>();
  for (const n of nodes) {
    if (n.gate) {
      for (const arm of n.arms) {
        const l = arm.link;
        if (arm.pedOnly) {
          const p = swEnd.get(`${l.id}:left:${arm.atA ? 'a' : 'b'}`);
          if (p) { const g = pn(p, { gate: true, node: n }); n.gatePed.push(g); cornerOf.set(`${l.id}:left:${arm.atA ? 'a' : 'b'}`, g); }
          continue;
        }
        for (const side of ['left', 'right'] as const) {
          const key = `${l.id}:${side}:${arm.atA ? 'a' : 'b'}`;
          const p = swEnd.get(key);
          if (p) { const g = pn(p, { gate: true, node: n }); n.gatePed.push(g); cornerOf.set(key, g); }
        }
      }
      continue;
    }
    const k = n.arms.length;
    for (let i = 0; i < k; i++) {
      const A = n.arms[i], B = n.arms[(i + 1) % k];
      const keys: string[] = [];
      if (!A.pedOnly) keys.push(`${A.link.id}:${sideOf(A, 'left')}:${A.atA ? 'a' : 'b'}`);
      if (!B.pedOnly) keys.push(`${B.link.id}:${sideOf(B, 'right')}:${B.atA ? 'a' : 'b'}`);
      const pts = keys.map((x) => swEnd.get(x)).filter(Boolean) as Pt[];
      if (!pts.length && !(A.pedOnly || B.pedOnly)) continue;
      const cp: Pt = pts.length ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] : n.p;
      const c = pn(cp, { node: n, corner: true });
      n.corners.push(c);
      for (const key of keys) if (swEnd.has(key)) cornerOf.set(key, c);
      (c as PedNode & { arms?: Arm[] }).arms = [A, B];
    }
    // ped-only arms: a mid node joined to both neighbouring corners
    for (let i = 0; i < k; i++) {
      const A = n.arms[i];
      if (!A.pedOnly) continue;
      const p = swEnd.get(`${A.link.id}:left:${A.atA ? 'a' : 'b'}`) ?? n.p;
      const m = pn(p, { node: n });
      midOf.set(A, m);
      cornerOf.set(`${A.link.id}:left:${A.atA ? 'a' : 'b'}`, m);
      const prev = n.corners.find((c) => (c as PedNode & { arms?: Arm[] }).arms?.[1] === A);
      const next = n.corners.find((c) => (c as PedNode & { arms?: Arm[] }).arms?.[0] === A);
      for (const c of [prev, next]) if (c) pe(m, c, [m.p, c.p], 3, 'link');
    }
    // crosswalks across arms with a carriageway
    for (let i = 0; i < k; i++) {
      const A = n.arms[i];
      if (A.pedOnly) continue;
      const right = n.corners.find((c) => (c as PedNode & { arms?: Arm[] }).arms?.[1] === A);
      const left = n.corners.find((c) => (c as PedNode & { arms?: Arm[] }).arms?.[0] === A);
      if (!right || !left || right === left) continue;
      // crossing line at setback-1.5 from the node, curb to curb
      const l = A.link, s = Math.max(1, A.setback - 1.5);
      const q = A.atA ? at(l.poly, s) : at(l.poly, l.poly.len - s);
      const pL: Pt = [q.x - q.dy * l.curb[0], q.y + q.dx * l.curb[0]];
      const pR: Pt = [q.x - q.dy * l.curb[1], q.y + q.dx * l.curb[1]];
      // order from the arm's right corner to its left corner
      const [p0, p1] = A.atA ? [pR, pL] : [pL, pR];
      const cw = pe(right, left, [right.p, p0, p1, left.p], 3.5, 'crosswalk', { arm: A });
      A.crosswalk = cw;
    }
  }
  // sidewalk edges
  for (const l of links) {
    for (const side of ['left', 'right'] as const) {
      const sd = l.side[side];
      const pts = swPts.get(`${l.id}:${side}`);
      if (!sd || !pts) continue;
      const ca = cornerOf.get(`${l.id}:${side}:a`) ?? pn(pts[0]);
      const cb = cornerOf.get(`${l.id}:${side}:b`) ?? pn(pts[pts.length - 1]);
      const all: Pt[] = [ca.p, ...pts, cb.p];
      const isPlaza = !l.side.right && l.strips.every((s) => SIDEWALKISH.has(s.type));
      pe(ca, cb, all, sd.eff, isPlaza ? 'plaza' : 'sidewalk', { link: l, side });
    }
  }

  // movements
  const moves: Movement[] = [];
  const bans = new Set([...(cfg.bans ?? []), ...(sc.bans ?? [])]);
  for (const n of nodes) {
    if (n.gate) continue;
    for (const ia of n.arms) {
      for (const oa of n.arms) {
        if (oa === ia) continue;
        if (bans.has(`${ia.link.id}>${n.id}>${oa.link.id}`)) continue;
        const inMotor = ia.inLanes.filter((x) => x.kind !== 'bike').sort((x, y) => x.idx - y.idx);
        const outMotor = oa.outLanes.filter((x) => x.kind !== 'bike').sort((x, y) => x.idx - y.idx);
        const inBike = ia.inLanes.filter((x) => x.kind === 'bike');
        const outBike = oa.outLanes.filter((x) => x.kind === 'bike');
        const sample = inMotor[0] ?? inBike[0], sampleOut = outMotor[0] ?? outBike[0];
        if (!sample || !sampleOut) continue;
        const e = at(sample.poly, sample.poly.len), s0 = at(sampleOut.poly, 0);
        const ang = turnAngle(e.dx, e.dy, s0.dx, s0.dy);
        if (Math.abs(ang) > 2.7) continue; // U-turn
        const turn: Turn = ang > 0.5 ? 'L' : ang < -0.5 ? 'R' : 'T';
        const pairs: [Lane, Lane, boolean][] = [];
        if (inMotor.length && outMotor.length) {
          const N = inMotor.length;
          // per kind (general / bus) so that cars always have a usable source and target lane
          const kinds: Kind[] = ['general', 'bus'];
          const edge = (ls: Lane[], k: Kind, leftmost: boolean) => { const x = ls.filter((l) => l.kind === k); return x.length ? (leftmost ? x[0] : x[x.length - 1]) : undefined; };
          for (const fk of kinds) {
            const ins = inMotor.filter((l) => l.kind === fk);
            if (!ins.length) continue;
            const src = turn === 'L' ? [ins[0]] : turn === 'R' ? [ins[ins.length - 1]] : ins;
            for (const f of src) {
              for (const tk of kinds) {
                if (fk === 'general' && tk === 'bus' && outMotor.some((l) => l.kind === 'general')) continue; // cars stay in general lanes when possible
                let t: Lane | undefined;
                if (turn === 'L') t = edge(outMotor, tk, true);
                else if (turn === 'R') t = edge(outMotor, tk, false);
                else {
                  const outs = outMotor.filter((l) => l.kind === tk);
                  if (outs.length) t = outs[Math.min(outs.length - 1, Math.round((ins.indexOf(f) * (outs.length - 1)) / Math.max(1, ins.length - 1)))];
                }
                if (t) pairs.push([f, t, false]);
              }
            }
          }
          void N;
        }
        // cyclists: from bike lane (or rightmost motor lane) to bike lane (or rightmost motor lane)
        const bf = inBike.length ? inBike : inMotor.length ? [inMotor[inMotor.length - 1]] : [];
        const bt = outBike.length ? outBike : outMotor.length ? [outMotor[outMotor.length - 1]] : [];
        for (const f of bf) for (const t of bt.slice(0, 1)) if (f.kind === 'bike' || t.kind === 'bike') pairs.push([f, t, true]);
        const seen = new Set<string>();
        for (const [f, t, bike] of pairs) {
          const key = f.id + '>' + t.id;
          if (seen.has(key)) continue;
          seen.add(key);
          const a = at(f.poly, f.poly.len), b = at(t.poly, 0);
          const pts = bezier(a, b, 10);
          moves.push({ id: `${f.id}>${t.id}`, node: n, from: f, to: t, poly: mkPoly(pts), turn, inArm: ia, outArm: oa, conflicts: [], crosswalks: [ia.crosswalk, oa.crosswalk].filter(Boolean) as PedEdge[], veh: [], bike, cwPos: new Map() });
        }
      }
    }
  }
  for (const m of moves) m.from.moves.push(m);
  // where each movement crosses its crosswalks (incoming crossing is just behind the stop line)
  for (const m of moves) for (const cw of m.crosswalks) {
    const pts = cw === m.inArm.crosswalk ? [m.from.poly.pts[m.from.poly.pts.length - 1], ...m.poly.pts.slice(0, 4)] : [...m.poly.pts.slice(-4), m.to.poly.pts[1] ?? m.to.poly.pts[0]];
    let best = { d: Infinity, s: cw.poly.len / 2 };
    for (const q of pts) { const r = distToPoly(cw.poly, q[0], q[1]); if (r.d < best.d) best = { d: r.d, s: r.s }; }
    m.cwPos.set(cw, best.s);
  }
  // conflicts
  const byNode = new Map<MNode, Movement[]>();
  for (const m of moves) { if (!byNode.has(m.node)) byNode.set(m.node, []); byNode.get(m.node)!.push(m); }
  for (const ms of byNode.values()) {
    for (let i = 0; i < ms.length; i++) for (let j = i + 1; j < ms.length; j++) {
      const a = ms[i], b = ms[j];
      if (a.from === b.from) continue; // diverging from the same lane
      const merge = a.to === b.to;
      const cross = polysIntersect(a.poly.pts.slice(1, -1), b.poly.pts.slice(1, -1));
      if (merge || cross) { a.conflicts.push(b); b.conflicts.push(a); }
    }
  }
  // dlink connectivity
  for (const m of moves) {
    const din = laneDl.get(m.from)!, dout = laneDl.get(m.to)!;
    if (!din.out.has(dout)) din.out.set(dout, []);
    din.out.get(dout)!.push(m);
  }

  // signals
  for (const sig of raw.signals) {
    const n = byId.get(sig.node);
    if (!n || n.gate) continue;
    n.name = sig.name;
    const plan = sc.signals?.[n.id] ?? cfg.signals[n.id] ?? 'auto';
    if (plan === 'none') continue;
    n.signal = buildSignal(n, plan, warnings);
  }
  for (const [id, plan] of Object.entries({ ...cfg.signals, ...(sc.signals ?? {}) })) {
    const n = byId.get(id);
    if (!n || n.gate || n.signal || plan === 'none') continue;
    n.signal = buildSignal(n, plan, warnings);
  }

  const model: Model = { nodes, links, lanes, dlinks, moves, pedNodes, pedEdges, byId, linkById, scenario: sc, cfg, raw, warnings };
  for (const n of nodes) if (n.signal) computePedSignals(n.signal, moves.filter((m) => m.node === n));
  return model;
}

function buildSignal(n: MNode, plan: SignalPlan | 'auto', warnings: string[]): SignalRT {
  const inArms = n.arms.filter((a) => a.inLanes.some((x) => x.kind !== 'bike'));
  let phases: { arms: Arm[]; green: number; start: number }[] = [];
  let cycle = 90, offset = 0;
  const yellow = 3, allRed = 2;
  if (plan !== 'auto') {
    cycle = plan.cycle; offset = plan.offset ?? 0;
    phases = plan.phases.map((p) => ({ arms: inArms.filter((a) => p.arms.includes(a.link.id)), green: p.green, start: 0 }));
    const covered = new Set(phases.flatMap((p) => p.arms));
    const missing = inArms.filter((a) => !covered.has(a));
    if (missing.length) {
      warnings.push(`רמזור ${n.id}: זרועות בלי פאזה (${missing.map((a) => a.link.name).join(', ')}), נוספו לפאזה הראשונה`);
      if (phases.length) phases[0].arms.push(...missing); else phases.push({ arms: missing, green: 30, start: 0 });
    }
  } else {
    const left = new Set(inArms);
    const groups: Arm[][] = [];
    for (const a of inArms) {
      if (!left.has(a)) continue;
      left.delete(a);
      const g = [a];
      for (const b of [...left]) if (angDiff(a.bearing, b.bearing) > 140) { g.push(b); left.delete(b); }
      groups.push(g);
    }
    const lost = groups.length * (yellow + allRed);
    const w = groups.map((g) => g.reduce((s, a) => s + a.link.rank * a.inLanes.filter((x) => x.kind !== 'bike').length, 0) || 1);
    const W = w.reduce((s, x) => s + x, 0);
    if (groups.length === 1) groups.push([]); // a single approach still gets a pedestrian phase
    const w2 = groups.length === w.length ? w : [...w, Math.max(1, W * 0.3)];
    const W2 = w2.reduce((s, x) => s + x, 0);
    const lost2 = groups.length * (yellow + allRed);
    phases = groups.map((g, i) => ({ arms: g, green: Math.max(10, Math.round(((cycle - lost2) * w2[i]) / W2)), start: 0 }));
    void lost;
  }
  let t = 0;
  for (const p of phases) { p.start = t; t += p.green + yellow + allRed; }
  if (Math.abs(t - cycle) > 0.5) cycle = t;
  // minimum green per phase: long enough for pedestrians to cross the widest street this phase blocks
  const minGreen = phases.map((p) => {
    let w = 0;
    for (const a of n.arms) if (!p.arms.includes(a) && !a.pedOnly) w = Math.max(w, Math.abs(a.link.curb[0] - a.link.curb[1]));
    return Math.max(8, Math.min(25, 5 + w / 1.2));
  });
  return { node: n, cycle, offset, phases, yellow, allRed, ped: new Map(), adaptive: plan === 'auto', arrivals: new Map(), lastCycle: -1, minGreen };
}

/** Re-split green times of an adaptive signal from the demand observed in the last cycle (Webster-style). */
export function adaptSignal(sig: SignalRT, queued: (a: Arm) => number) {
  const lost = sig.phases.length * (sig.yellow + sig.allRed);
  const avail = sig.cycle - lost;
  const crit = sig.phases.map((p) => Math.max(0.5, ...p.arms.map((a) => {
    const lanes = Math.max(1, a.inLanes.filter((l) => l.kind === 'general').length);
    return ((sig.arrivals.get(a) ?? 0) + 0.5 * queued(a)) / lanes;
  })));
  const tot = crit.reduce((s, x) => s + x, 0);
  let greens = crit.map((c, i) => Math.max(sig.minGreen[i], (avail * c) / tot));
  const over = greens.reduce((s, g) => s + g, 0) - avail;
  if (over > 0) { const flex = greens.map((g, i) => g - sig.minGreen[i]); const F = flex.reduce((s, x) => s + x, 0) || 1; greens = greens.map((g, i) => g - (over * flex[i]) / F); }
  let t = 0;
  sig.phases.forEach((p, i) => { p.green = 0.6 * p.green + 0.4 * greens[i]; });
  const sum = sig.phases.reduce((s, p) => s + p.green, 0);
  sig.phases.forEach((p) => { p.green *= avail / sum; p.start = t; t += p.green + sig.yellow + sig.allRed; });
  sig.arrivals.clear();
}

/** 'G' | 'Y' | 'R' for an arm at time t. */
export function armState(sig: SignalRT, arm: Arm, t: number): 'G' | 'Y' | 'R' {
  const tau = (((t + sig.offset) % sig.cycle) + sig.cycle) % sig.cycle;
  for (const p of sig.phases) {
    if (!p.arms.includes(arm)) continue;
    if (tau >= p.start && tau < p.start + p.green) return 'G';
    if (tau >= p.start + p.green && tau < p.start + p.green + sig.yellow) return 'Y';
  }
  return 'R';
}

export function computePedSignals(sig: SignalRT, ms: Movement[]) {
  const C = Math.ceil(sig.cycle);
  for (const arm of sig.node.arms) {
    const cw = arm.crosswalk;
    if (!cw) continue;
    // crosswalk across `arm` is red while any through movement entering or leaving this arm has green/yellow
    const blockers = ms.filter((m) => m.turn === 'T' && !m.bike && (m.inArm === arm || m.outArm === arm));
    const green = new Uint8Array(C);
    for (let t = 0; t < C; t++) green[t] = blockers.some((m) => armState(sig, m.inArm, t - sig.offset + 0.5) !== 'R') ? 0 : 1;
    const remain = new Float32Array(C);
    for (let t = 0; t < C; t++) {
      if (!green[t]) { remain[t] = 0; continue; }
      let k = 0;
      while (k < C && green[(t + k) % C]) k++;
      remain[t] = k >= C ? 999 : k;
    }
    sig.ped.set(cw, { green, remain });
  }
}

export function pedGreen(sig: SignalRT, cw: PedEdge, t: number): number {
  const x = sig.ped.get(cw);
  if (!x) return 999;
  const C = x.green.length;
  const tau = Math.floor((((t + sig.offset) % C) + C) % C);
  return x.green[tau] ? x.remain[tau] : 0;
}
