// Question 2: how traffic directions on the inner streets change parking supply and access.
// Same method as yonatanback.com/block (reachability from every entrance, the loop back to a street),
// plus a deterministic expected cruising distance: with occupancy p each spot passed is free with
// probability (1-p), so the first free spot is found after k spots with probability p^k (1-p).
import type { Block, Seg } from './block';
import { TODAY } from './block';
import { buildNet, specFromSettings, assign, type Arc, type LaneSpec, type Net } from './assign';

export type Mode = 'fwd' | 'back' | 'two' | 'none';
export const POINTS = ['his0', 'his1', 'his2', 'his3', 'lev'] as const;
export type PointId = (typeof POINTS)[number];
export const TODAY_MODES: Record<PointId, Mode> = { his0: 'fwd', his1: 'two', his2: 'two', his3: 'fwd', lev: 'none' };

const LANE1 = 3.2, LANE2 = 2.9, PARK = 2.1, SPOT = 5.5;
const MIN_WALK: Record<string, number> = { his: 2.2, lev: 1.8 };

export function rowOf(B: Block, seg: Seg): number { return seg.street === 'lev' ? B.cfg.lev.row : B.cfg.streets.his.row; }

/** Parking sides that fit next to the lanes of a mode (null = the mode does not fit). */
export function parkingSides(B: Block, seg: Seg, mode: Mode): number | null {
  const carriage = rowOf(B, seg) - 2 * MIN_WALK[seg.street === 'lev' ? 'lev' : 'his'];
  const lanes = mode === 'two' ? 2 * LANE2 : mode === 'none' ? 0 : LANE1;
  if (lanes > carriage + 1e-6) return null;
  if (mode === 'none') return 0;
  return Math.min(2, Math.floor((carriage - lanes) / PARK + 1e-6));
}
export function spots(B: Block, seg: Seg, mode: Mode): number {
  const s = parkingSides(B, seg, mode) ?? 0;
  return s * Math.max(0, Math.floor((seg.len - 12) / SPOT));
}

export function segOf(B: Block, id: PointId): Seg { return id === 'lev' ? B.lev : B.bySt.his[+id.slice(3)]; }

export function specFor(B: Block, modes: Record<PointId, Mode>) {
  const over: Record<string, LaneSpec | null> = {};
  for (const id of POINTS) {
    const m = modes[id], seg = segOf(B, id);
    const p = parkingSides(B, seg, m) ?? 0;
    over[seg.id] = m === 'none' ? null : { fwd: m === 'back' ? 0 : 1, back: m === 'fwd' ? 0 : 1, busFwd: false, busBack: false, parking: p };
  }
  return specFromSettings(TODAY, over);
}

// -------- routing on arcs (no U-turns), distances in metres --------
function dijkstra(net: Net, starts: Arc[], goal: (a: Arc) => boolean, B: Block, startCost = true): Arc[] | null {
  const dist = new Map<Arc, number>(), prev = new Map<Arc, Arc>(), done = new Set<Arc>(), q: Arc[] = [];
  for (const s of starts) if (s.lanes > 0) { dist.set(s, startCost ? s.seg.len : 0); q.push(s); }
  while (q.length) {
    let bi = 0;
    for (let i = 1; i < q.length; i++) if (dist.get(q[i])! < dist.get(q[bi])!) bi = i;
    const a = q.splice(bi, 1)[0];
    if (done.has(a)) continue;
    done.add(a);
    if (goal(a)) { const p = [a]; let x = a; while (prev.has(x)) { x = prev.get(x)!; p.unshift(x); } return p; }
    if (B.gates.has(a.to)) continue;
    for (const n of net.out.get(a.to) ?? []) {
      if (n.lanes <= 0 || n.seg === a.seg) continue;
      const d = dist.get(a)! + n.seg.len;
      if (!dist.has(n) || d < dist.get(n)!) { dist.set(n, d); prev.set(n, a); q.push(n); }
    }
  }
  return null;
}
const plen = (p: Arc[]) => p.reduce((s, a) => s + a.seg.len, 0);

export interface ParkingResult {
  spots: number; perSeg: { id: PointId; seg: Seg; spots: number; sides: number; reach: number; loop: number | null }[];
  singleEntry: number; unreachable: number; cruise: number; cruiseTime: number; giveUp: number; through: number;
  tours: Arc[][]; entries: string[];
}

export function parking(B: Block, modes: Record<PointId, Mode>, occupancy: number): ParkingResult {
  const spec = specFor(B, modes);
  const net = buildNet(B, spec);
  const entries = B.cfg.arms.filter((a) => a.dir !== 'out').map((a) => a.to);
  const pSegs = POINTS.map((id) => ({ id, seg: segOf(B, id), mode: modes[id] }));
  const spotOf = new Map<Seg, number>(pSegs.map((x) => [x.seg, spots(B, x.seg, x.mode)]));
  const perSeg = pSegs.map(({ id, seg, mode }) => {
    const arcs = net.arcs.filter((a) => a.seg === seg && a.lanes > 0);
    let reach = 0;
    for (const g of entries) if (arcs.length && dijkstra(net, net.out.get(g) ?? [], (a) => a.seg === seg, B)) reach++;
    // loop: from the end of the street back onto it
    let loop: number | null = null;
    for (const a of arcs) { const p = dijkstra(net, (net.out.get(a.to) ?? []).filter((n) => n.seg !== seg), (x) => x.seg === seg, B); if (p) loop = Math.min(loop ?? Infinity, plen(p)); }
    return { id, seg, spots: spotOf.get(seg)!, sides: parkingSides(B, seg, mode) ?? 0, reach, loop };
  });
  const total = perSeg.reduce((s, x) => s + x.spots, 0);
  // expected cruising: entrance -> target street, then keep circling the parking streets greedily
  let cruise = 0, giveUp = 0, w = 0, unreachableW = 0;
  const tours: Arc[][] = [];
  const CAP = 2500; // metres of searching before giving up
  for (const g of entries) {
    const gw = B.cfg.gateCars[g] ?? 50;
    for (const t of perSeg.filter((x) => x.spots > 0)) {
      const ww = gw * t.spots;
      const first = dijkstra(net, net.out.get(g) ?? [], (a) => a.seg === t.seg, B);
      if (!first) { unreachableW += ww; continue; }
      // build the route: approach, then greedily the nearest parking street not visited in this lap
      const route: Arc[] = [...first];
      let visited = new Set<Seg>([t.seg]), cur = first[first.length - 1], len = 0;
      while (len < CAP) {
        const left = perSeg.filter((x) => x.spots > 0 && !visited.has(x.seg));
        if (!left.length) visited = new Set();
        const tgt = new Set((left.length ? left : perSeg.filter((x) => x.spots > 0)).map((x) => x.seg));
        const nx = dijkstra(net, (net.out.get(cur.to) ?? []).filter((n) => n.seg !== cur.seg), (a) => tgt.has(a.seg), B, true);
        if (!nx) break;
        route.push(...nx);
        cur = nx[nx.length - 1];
        visited.add(cur.seg);
        len += plen(nx);
      }
      if (tours.length < 12) tours.push(route);
      // walk the route from the first parking street: spots are met evenly along each parking street
      let d = 0, k = 0, e = 0, started = false;
      let pNone = 1;
      for (const a of route) {
        const n = spotOf.get(a.seg) ?? 0;
        if (n > 0) started = true;
        if (!started) continue;
        for (let i = 0; i < n && d < CAP; i++) {
          const pos = d + ((i + 0.5) / n) * a.seg.len;
          e += pos * pNone * (1 - occupancy);
          pNone *= occupancy;
          k++;
        }
        d += a.seg.len;
        if (d >= CAP) break;
      }
      e += Math.min(d, CAP) * pNone;
      cruise += e * ww; giveUp += pNone * ww; w += ww;
      void k;
    }
  }
  const through = (() => {
    const r = assign(B, TODAY, spec);
    let mx = 0;
    for (const seg of B.bySt.his) mx = Math.max(mx, r.net.arcs.filter((a) => a.seg === seg).reduce((s, a) => s + (r.flow.get(a) ?? 0), 0));
    return mx;
  })();
  return {
    spots: total, perSeg, singleEntry: perSeg.filter((x) => x.spots > 0 && x.reach === 1).length,
    unreachable: w + unreachableW > 0 ? unreachableW / (w + unreachableW) : 0,
    cruise: w ? cruise / w : 0, cruiseTime: w ? cruise / w / (15 / 3.6) : 0, giveUp: w ? giveUp / w : 0, through, tours, entries,
  };
}
