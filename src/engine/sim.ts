// Microscopic simulation of vehicles (IDM car-following, signals, priority, lane changes, buses,
// deliveries), cyclists and pedestrians (Weidmann speed-density) on a built Model.
import { at, distToPoly } from './geom';
import { rng, normal, poisson, pick } from './rng';
import { armState, pedGreen, adaptSignal, computePedSignals } from './network';
import type { Model, Lane, Movement, Veh, DLink, MNode, PedEdge, PedNode, MLink } from './network';
import type { DemandParams } from './types';

export const DT = 0.1;

// ---------------- pedestrians ----------------
export interface Anchor { edge: PedEdge; s: number; gen: number; att: number; kind: 'gate' | 'biz' | 'home' | 'poi' | 'bus'; name?: string; stop?: BusStopRT }
export interface Ped {
  id: number; path: { e: PedEdge; fwd: boolean }[]; pi: number; s: number; endS: number; v0: number; lat: number;
  wait: number; waiting: boolean; bike: boolean; born: number; dead?: boolean; dest: Anchor; slowed?: boolean;
}
export interface BusStopRT { name: string; dl: DLink; s: number; anchor?: Anchor; waiting: number; link: MLink; side: number }

// ---------------- statistics ----------------
export interface DlStat { veh: number; persons: number; bus: number; bike: number; delivery: number; tSum: number; tFree: number; n: number }
export interface LaneStat { qMax: number; qSum: number; samples: number }
export interface NodeStat { delay: number; n: number; blockedBox: number }
export interface EdgeStat { passes: number; rhoMax: number; rhoSum: number; samples: number; pedSec: number; bikeConflicts: number }
export interface CwStat { wait: number; n: number; maxQueue: number }

export class Sim {
  m: Model; d: DemandParams; t = 0; r: () => number; rr: () => number;
  vehs: Veh[] = []; peds: Ped[] = []; parked: Veh[] = [];
  nextId = 1;
  anchors: Anchor[] = [];
  stops: BusStopRT[] = [];
  gateVeh: { node: MNode; rate: number; dls: DLink[]; queue: Veh[] }[] = [];
  gateBike: { node: MNode; rate: number; dls: DLink[] }[] = [];
  busRoutes: { name: string; route: DLink[]; headway: number; next: number; stops: BusStopRT[] }[] = [];
  deliveryTargets: { dl: DLink; lane: Lane; rate: number }[] = [];
  exits: MNode[] = [];
  pedDist: Float32Array = new Float32Array(0); pedNext: Int32Array = new Int32Array(0);
  // stats
  statT0 = 0;
  dl = new Map<DLink, DlStat>();
  lane = new Map<Lane, LaneStat>();
  node = new Map<MNode, NodeStat>();
  edge = new Map<PedEdge, EdgeStat>();
  cw = new Map<PedEdge, CwStat>();
  trips = { veh: 0, delay: 0, persons: 0, peds: 0, pedTime: 0, pedFree: 0, bikes: 0 };
  spawnFail = 0;
  private sampleAcc = 0; private routeAcc = 0;

  constructor(model: Model, demand: DemandParams, seed = 1) {
    this.m = model; this.d = demand; this.r = rng(seed); this.rr = rng(seed * 7919 + 13);
    for (const d of model.dlinks) for (const l of [...d.motor, ...d.bike]) this.laneDl.set(l, d);
    for (const mv of model.moves) {
      if (!this.movesIn.has(mv.to)) this.movesIn.set(mv.to, []);
      this.movesIn.get(mv.to)!.push(mv);
      for (const cw of mv.crosswalks) { if (!this.cwMoves.has(cw)) this.cwMoves.set(cw, []); this.cwMoves.get(cw)!.push(mv); }
    }
    this.setupPeds();
    this.setupDemand();
    this.resetStats();
  }

  get busLaneActive(): boolean {
    const [a, b] = this.m.cfg.busLaneHours;
    const h = this.d.hour;
    return h >= a && h < b;
  }
  prof(kind: 'car' | 'ped' | 'bike' | 'bus'): number {
    const p = this.m.cfg.profiles[kind];
    return p[Math.max(0, Math.min(23, Math.floor(this.d.hour)))] ?? 1;
  }

  // ============ setup ============
  setupDemand() {
    const m = this.m, cfg = m.cfg;
    for (const n of m.nodes) {
      if (!n.gate) continue;
      const outs = m.dlinks.filter((d) => d.from === n && d.motor.length);
      const ins = m.dlinks.filter((d) => d.to === n);
      if (ins.length) this.exits.push(n);
      if (outs.length) {
        const rank = Math.max(...outs.map((d) => d.link.rank));
        const def = rank >= 3 ? 450 : rank === 2 ? 220 : 50;
        const lanes = outs.reduce((s, d) => s + d.motor.filter((l) => l.kind === 'general').length, 0);
        const rate = (cfg.gateVeh[n.id] ?? def * Math.max(1, Math.min(2, lanes) * 0.75));
        this.gateVeh.push({ node: n, rate, dls: outs, queue: [] });
      }
      const bouts = m.dlinks.filter((d) => d.from === n && (d.bike.length || d.motor.some((l) => l.kind === 'general')));
      if (bouts.length) {
        const hasLane = bouts.some((d) => d.bike.length);
        const rate = cfg.gateBike[n.id] ?? (hasLane ? 120 : bouts[0].link.rank >= 2 ? 40 : 10);
        this.gateBike.push({ node: n, rate, dls: bouts });
      }
    }
    // bus routes
    for (const br of cfg.busRoutes) {
      const from = m.byId.get(br.from), to = m.byId.get(br.to);
      if (!from || !to) { m.warnings.push(`קו ${br.name}: צומת לא קיים`); continue; }
      let best: DLink[] | null = null;
      for (const d0 of m.dlinks.filter((d) => d.from === from && d.motor.length)) {
        const r = this.route(d0, to, 'bus', false);
        if (r && (!best || len(r) < len(best))) best = r;
      }
      if (!best) { m.warnings.push(`קו ${br.name}: אין מסלול חוקי לאוטובוס בתרחיש הזה`); continue; }
      const stops = this.stops.filter((s) => best!.includes(s.dl));
      this.busRoutes.push({ name: br.name, route: best, headway: br.headway, next: this.r() * br.headway, stops });
    }
    // delivery targets: curb lanes in front of businesses
    for (const dl of m.dlinks) {
      const curb = dl.motor.filter((l) => l.kind === 'general').slice(-1)[0];
      if (!curb) continue;
      const side = dl.dir === 'ab' ? 'right' : 'left';
      const biz = dl.link.raw.businesses[side];
      if (biz > 0) this.deliveryTargets.push({ dl, lane: curb, rate: Math.min(biz, 20) });
    }
  }

  setupPeds() {
    const m = this.m, cfg = m.cfg;
    const N = m.pedNodes.length;
    // all-pairs shortest paths (Floyd-Warshall) with a small extra cost for crossings
    const D = new Float32Array(N * N).fill(Infinity), Nx = new Int32Array(N * N).fill(-1);
    for (let i = 0; i < N; i++) { D[i * N + i] = 0; Nx[i * N + i] = i; }
    for (const e of m.pedEdges) {
      const c = e.poly.len + (e.kind === 'crosswalk' ? (e.arm?.node.signal ? 25 : 4) : 0);
      const a = e.a.id, b = e.b.id;
      if (c < D[a * N + b]) { D[a * N + b] = c; D[b * N + a] = c; Nx[a * N + b] = b; Nx[b * N + a] = a; }
    }
    for (let k = 0; k < N; k++) for (let i = 0; i < N; i++) {
      const dik = D[i * N + k];
      if (dik === Infinity) continue;
      for (let j = 0; j < N; j++) {
        const v = dik + D[k * N + j];
        if (v < D[i * N + j]) { D[i * N + j] = v; Nx[i * N + j] = Nx[i * N + k]; }
      }
    }
    this.pedDist = D; this.pedNext = Nx;
    // anchors
    const sidewalks = m.pedEdges.filter((e) => e.kind === 'sidewalk' || e.kind === 'plaza');
    for (const n of m.nodes) for (const g of n.gatePed) {
      const e = g.edges[0];
      if (!e) continue;
      const rank = e.link?.rank ?? 1;
      const rate = cfg.gatePed[n.id] ?? (rank >= 3 ? 220 : rank === 2 ? 110 : 35);
      this.anchors.push({ edge: e, s: e.a === g ? 0 : e.poly.len, gen: rate, att: rate, kind: 'gate' });
    }
    for (const e of sidewalks) {
      const l = e.link!;
      const side = e.side!;
      const biz = e.kind === 'plaza' ? l.raw.businesses.left + l.raw.businesses.right : l.raw.businesses[side];
      // registered businesses per frontage; malls register hundreds at one address, so cap (malls are POIs)
      const b = Math.min(biz, 20);
      if (b > 0) this.anchors.push({ edge: e, s: e.poly.len * (0.3 + 0.4 * this.r()), gen: b * 5, att: b * 5, kind: 'biz' });
      const homes = l.raw.addresses / (l.side.left && l.side.right ? 2 : 1);
      if (homes > 0) this.anchors.push({ edge: e, s: e.poly.len * (0.2 + 0.6 * this.r()), gen: homes * 1.5, att: homes * 1.5, kind: 'home' });
    }
    // points of interest
    const [lon0, lat0] = m.raw.origin;
    const kx = Math.cos((lat0 * Math.PI) / 180) * 111320, ky = 110574;
    for (const poi of cfg.pois) {
      const x = (poi.lonlat[0] - lon0) * kx, y = (poi.lonlat[1] - lat0) * ky;
      let best: { e: PedEdge; d: number; s: number } | null = null;
      for (const e of sidewalks) { const q = distToPoly(e.poly, x, y); if (!best || q.d < best.d) best = { e, d: q.d, s: q.s }; }
      if (best) this.anchors.push({ edge: best.e, s: best.s, gen: poi.peds, att: poi.peds, kind: 'poi', name: poi.name });
    }
    // bus stops: located on the curb side of the matching direction
    for (const st of m.raw.busStops) {
      const l = m.linkById.get(st.link);
      if (!l) continue;
      const dir: 'ab' | 'ba' = st.side < 0 ? 'ab' : 'ba';
      const dl = m.dlinks.find((d) => d.link === l && d.dir === dir && d.motor.length);
      if (!dl) continue;
      const sbA = l.poly.len - dl.len; // approximate total setback
      const along = dir === 'ab' ? st.along - sbA / 2 : l.poly.len - st.along - sbA / 2;
      const s = Math.max(8, Math.min(dl.len - 6, along));
      const side = dir === 'ab' ? 'right' : 'left';
      const e = sidewalks.find((x) => x.link === l && x.side === side);
      const stop: BusStopRT = { name: st.name, dl, s, waiting: 0, link: l, side: st.side };
      if (e) {
        const q = distToPoly(e.poly, st.p[0], st.p[1]);
        stop.anchor = { edge: e, s: q.s, gen: 0, att: 60, kind: 'bus', name: st.name, stop };
        this.anchors.push(stop.anchor);
      }
      this.stops.push(stop);
    }
  }

  resetStats() {
    this.statT0 = this.t;
    this.dl.clear(); this.lane.clear(); this.node.clear(); this.edge.clear(); this.cw.clear();
    this.trips = { veh: 0, delay: 0, persons: 0, peds: 0, pedTime: 0, pedFree: 0, bikes: 0 };
    this.gateStats.clear();
    for (const d of this.m.dlinks) this.dl.set(d, { veh: 0, persons: 0, bus: 0, bike: 0, delivery: 0, tSum: 0, tFree: 0, n: 0 });
    for (const l of this.m.lanes) this.lane.set(l, { qMax: 0, qSum: 0, samples: 0 });
    for (const n of this.m.nodes) this.node.set(n, { delay: 0, n: 0, blockedBox: 0 });
    for (const e of this.m.pedEdges) { this.edge.set(e, { passes: 0, rhoMax: 0, rhoSum: 0, samples: 0, pedSec: 0, bikeConflicts: 0 }); if (e.kind === 'crosswalk') this.cw.set(e, { wait: 0, n: 0, maxQueue: 0 }); }
  }

  // ============ routing ============
  laneOk(l: Lane, cls: Veh['cls']): boolean {
    if (cls === 'bike') return l.kind === 'bike' || l.kind === 'general';
    if (l.kind === 'bike') return false;
    if (l.kind === 'bus') return cls === 'bus' || !this.busLaneActive;
    return true;
  }
  movesFor(din: DLink, dout: DLink, cls: Veh['cls']): Movement[] {
    const ms = din.out.get(dout) ?? [];
    return ms.filter((mv) => this.laneOk(mv.from, cls) && this.laneOk(mv.to, cls) && (cls === 'bike' ? true : !mv.bike));
  }
  dlOk(d: DLink, cls: Veh['cls']): boolean {
    return (cls === 'bike' ? [...d.bike, ...d.motor] : d.motor).some((l) => this.laneOk(l, cls));
  }

  /** Dijkstra over directed links; cost = current travel time estimate (+ noise for route choice). */
  route(start: DLink, dest: MNode | null, cls: Veh['cls'], noisy = true, via?: DLink): DLink[] | null {
    if (via) {
      const a = start === via ? [via] : this.dijkstra(start, null, cls, noisy, undefined, via);
      if (!a) return null;
      const b = this.dijkstra(via, dest, cls, noisy);
      return b ? [...a, ...b.slice(1)] : null;
    }
    return this.dijkstra(start, dest, cls, noisy);
  }
  private dijkstra(start: DLink, dest: MNode | null, cls: Veh['cls'], noisy: boolean, _u?: undefined, target?: DLink): DLink[] | null {
    if (!this.dlOk(start, cls)) return null;
    const dist = new Map<DLink, number>(), prev = new Map<DLink, DLink>(), done = new Set<DLink>();
    const q: DLink[] = [start];
    dist.set(start, start.tt);
    const noise = () => (noisy ? Math.max(0.5, 1 + 0.25 * normal(this.rr)) : 1);
    while (q.length) {
      let bi = 0;
      for (let i = 1; i < q.length; i++) if (dist.get(q[i])! < dist.get(q[bi])!) bi = i;
      const cur = q.splice(bi, 1)[0];
      if (done.has(cur)) continue;
      done.add(cur);
      if ((target && cur === target) || (!target && dest && cur.to === dest) || (!target && !dest && cur.to.gate)) {
        const path = [cur];
        let x = cur;
        while (prev.has(x)) { x = prev.get(x)!; path.unshift(x); }
        return path;
      }
      if (cur.to.gate) continue;
      for (const nx of cur.out.keys()) {
        if (!this.dlOk(nx, cls) || !this.movesFor(cur, nx, cls).length) continue;
        const mv = cur.out.get(nx)![0];
        const pen = mv.turn === 'L' ? 6 : mv.turn === 'R' ? 3 : 0;
        const c = dist.get(cur)! + (nx.tt + pen) * noise();
        if (!dist.has(nx) || c < dist.get(nx)!) { dist.set(nx, c); prev.set(nx, cur); q.push(nx); }
      }
    }
    return null;
  }
  routeTo(start: DLink, target: DLink, cls: Veh['cls']): DLink[] | null { return this.dijkstra(start, null, cls, true, undefined, target); }

  // ============ spawning ============
  mkVeh(cls: Veh['cls'], route: DLink[]): Veh {
    const r = this.r;
    const p = cls === 'bus' ? { len: 12, a: 1.0, b: 1.8, T: 1.5, s0: 2.5, f: 0.75 }
      : cls === 'delivery' ? { len: 7, a: 1.2, b: 2, T: 1.4, s0: 2.2, f: 0.9 }
      : cls === 'bike' ? { len: 1.8, a: 1.0, b: 2, T: 0.9, s0: 1, f: 1 }
      : { len: 4.5, a: 2.0, b: 2.5, T: 0.95, s0: 1.8, f: 1 };
    const v0f = cls === 'bike' ? 0.75 + 0.5 * r() : (0.9 + 0.2 * r()) * p.f;
    return {
      id: this.nextId++, cls, len: p.len, v: 0, s: 0, a: 0, lane: null, mv: null, route, ri: 0, next: null,
      v0: v0f, T: p.T * (0.85 + 0.3 * r()), amax: p.a, b: p.b, s0: p.s0, committed: false, waitT: 0, born: this.t, free: 0,
      persons: cls === 'bus' ? this.d.busOccupancy : cls === 'bike' || cls === 'delivery' ? 1 : this.d.carOccupancy,
      stops: [], dwell: 0, lat: 0, latV: 0, stoppedT: 0, dest: route[route.length - 1].to, lcT: 0, queueT: 0,
    };
  }

  insert(v: Veh, dl: DLink, s: number, laneHint?: Lane): boolean {
    const cands = (v.cls === 'bike' ? (dl.bike.length ? dl.bike : dl.motor.filter((l) => l.kind === 'general').slice(-1)) : dl.motor).filter((l) => this.laneOk(l, v.cls));
    const nextDl = v.route[v.ri + 1];
    let best: Lane | null = null, bestScore = -Infinity;
    for (const l of laneHint ? [laneHint, ...cands] : cands) {
      const last = l.veh[l.veh.length - 1];
      const room = last ? last.s - last.len - s : 999;
      if (room < v.s0 + 2) continue;
      const serves = !nextDl || l.moves.some((mv) => this.mvToDl(mv) === nextDl && this.laneOk(mv.to, v.cls));
      const score = room + (serves ? 100 : 0) + (v.cls === 'bus' && l.kind === 'bus' ? 50 : 0);
      if (score > bestScore) { bestScore = score; best = l; }
    }
    if (!best) return false;
    const last = best.veh[best.veh.length - 1];
    v.lane = best; v.s = s; v.v = Math.min(best.vmax * v.v0, last ? Math.min(last.v, 8) : best.vmax * 0.7);
    best.veh.push(v);
    (v as Veh & { tEnter?: number }).tEnter = this.t;
    this.countDl(v, dl);
    this.pickNext(v);
    return true;
  }

  laneDl = new Map<Lane, DLink>();
  movesIn = new Map<Lane, Movement[]>();
  cwMoves = new Map<PedEdge, Movement[]>();
  mvToDl(mv: Movement): DLink | undefined { return this.laneDl.get(mv.to); }

  /** Cars waiting outside the map at the entry gates. */
  outside(): number { return this.gateVeh.reduce((s, g) => s + g.queue.length, 0); }

  spawnVehicles(dt: number) {
    const pc = this.prof('car') * this.d.carScale;
    for (const g of this.gateVeh) {
      if (g.queue.length) {
        const v = g.queue[0];
        if (this.insert(v, v.route[0], 0)) { g.queue.shift(); this.vehs.push(v); this.gateStat(g.node).entered++; }
      }
      if (this.r() > (g.rate * pc * dt) / 3600) continue;
      const d0 = g.dls[Math.floor(this.r() * g.dls.length)];
      const exits = this.reachable(d0, 'car');
      const dest = pick(this.r, exits, (x) => this.destWeight(d0, 'car', x));
      if (!dest) { this.gateStat(g.node).noRoute++; continue; }
      const gs = this.gateStat(g.node);
      gs.demand++;
      const route = this.route(d0, dest, 'car');
      if (!route) { gs.noRoute++; continue; }
      const v = this.mkVeh('car', route);
      // vertical queue outside the map: the car waits there (and its waiting counts as delay)
      if (g.queue.length || !this.insert(v, d0, 0)) { if (g.queue.length < 300) g.queue.push(v); gs.blocked++; continue; }
      gs.entered++;
      this.vehs.push(v);
    }
    // bikes
    const pb = this.prof('bike') * this.d.bikeScale;
    for (const g of this.gateBike) {
      if (this.r() > (g.rate * pb * dt) / 3600) continue;
      const d0 = g.dls[Math.floor(this.r() * g.dls.length)];
      const exits = this.reachable(d0, 'bike');
      const dest = pick(this.r, exits, (x) => this.destWeight(d0, 'bike', x));
      if (!dest) continue;
      const route = this.route(d0, dest, 'bike');
      if (!route) continue;
      const noLane = route.reduce((s, d) => s + (d.bike.length ? 0 : d.len), 0) / Math.max(1, len(route));
      if (noLane > 0.5 && this.r() < this.d.sidewalkCycling) { this.spawnSidewalkBike(g.node, dest); continue; }
      const v = this.mkVeh('bike', route);
      if (this.insert(v, d0, 0)) this.vehs.push(v);
    }
    // buses
    const pbus = this.prof('bus');
    for (const br of this.busRoutes) {
      br.next -= dt * pbus;
      if (br.next > 0) continue;
      br.next += br.headway * (0.7 + 0.6 * this.r());
      const v = this.mkVeh('bus', br.route.slice());
      v.stops = br.stops.map((st) => ({ s: st.s, dir: st.dl, dwell: 0, kind: 'bus' as const }));
      (v as Veh & { busStops?: BusStopRT[] }).busStops = br.stops;
      if (this.insert(v, br.route[0], 0)) this.vehs.push(v);
    }
    // deliveries
    const rate = this.d.deliveriesPerHour / 10 * this.prof('car');
    for (const dt0 of this.deliveryTargets) {
      if (this.r() > (dt0.rate * rate * dt) / 3600) continue;
      const g = pick(this.r, this.gateVeh, (x) => x.rate);
      if (!g) continue;
      const d0 = g.dls[Math.floor(this.r() * g.dls.length)];
      const exits = this.reachable(dt0.dl, 'delivery');
      const dest = exits[Math.floor(this.r() * exits.length)];
      if (!dest) continue;
      const route = this.route(d0, dest, 'delivery', true, dt0.dl);
      if (!route) continue;
      const v = this.mkVeh('delivery', route);
      v.stops = [{ s: dt0.dl.len * (0.25 + 0.5 * this.r()), dir: dt0.dl, dwell: 180 + 300 * this.r(), kind: 'delivery' }];
      if (this.insert(v, d0, 0)) this.vehs.push(v);
    }
  }

  private reach = new Map<string, MNode[]>();
  private reachW = new Map<string, Map<MNode, number>>();
  /** Exit gates reachable from a directed link for a class (cached; bus-lane hours can change it). */
  reachable(d0: DLink, cls: Veh['cls']): MNode[] {
    const key = d0.id + '|' + cls + '|' + this.busLaneActive;
    let r = this.reach.get(key);
    if (!r) {
      // free-flow Dijkstra to every exit; the destination weight favours continuing along the same
      // street and nearby exits (gravity model), so most traffic is through traffic on its own street
      const dist = new Map<DLink, number>([[d0, d0.ttFree]]), done = new Set<DLink>(), q = [d0];
      const w = new Map<MNode, number>();
      while (q.length) {
        let bi = 0;
        for (let i = 1; i < q.length; i++) if (dist.get(q[i])! < dist.get(q[bi])!) bi = i;
        const c = q.splice(bi, 1)[0];
        if (done.has(c)) continue;
        done.add(c);
        if (c.to.gate) {
          if (c.to !== d0.from && !w.has(c.to)) {
            const same = c.link.name === d0.link.name ? 4 : 1;
            w.set(c.to, c.link.rank ** 2 * same * Math.exp(-dist.get(c)! / 50));
          }
          continue;
        }
        for (const nx of c.out.keys()) {
          if (!this.dlOk(nx, cls) || !this.movesFor(c, nx, cls).length) continue;
          const mv = c.out.get(nx)![0];
          const dd = dist.get(c)! + nx.ttFree + (mv.turn === 'T' ? 0 : 8);
          if (!dist.has(nx) || dd < dist.get(nx)!) { dist.set(nx, dd); q.push(nx); }
        }
      }
      r = [...w.keys()];
      this.reach.set(key, r);
      this.reachW.set(key, w);
    }
    return r;
  }
  destWeight(d0: DLink, cls: Veh['cls'], x: MNode): number {
    return this.reachW.get(d0.id + '|' + cls + '|' + this.busLaneActive)?.get(x) ?? 0;
  }
  gateStats = new Map<MNode, { demand: number; entered: number; blocked: number; noRoute: number }>();
  gateStat(n: MNode) {
    let g = this.gateStats.get(n);
    if (!g) { g = { demand: 0, entered: 0, blocked: 0, noRoute: 0 }; this.gateStats.set(n, g); }
    return g;
  }

  // ============ vehicle dynamics ============
  pickNext(v: Veh) {
    const lane = v.lane!;
    const cur = v.route[v.ri], nx = v.route[v.ri + 1];
    v.next = null; v.committed = false;
    if (!nx) return;
    const ms = this.movesFor(cur, nx, v.cls).filter((mv) => mv.from === lane);
    if (!ms.length) return;
    // prefer least loaded target lane
    let best = ms[0], bl = Infinity;
    for (const mv of ms) { const load = mv.to.veh.length + mv.veh.length; if (load < bl) { bl = load; best = mv; } }
    v.next = best;
  }

  idm(v: Veh, vmax: number, gap: number, dv: number): number {
    const v0 = Math.max(0.5, vmax * v.v0);
    const ss = v.s0 + Math.max(0, v.v * v.T + (v.v * dv) / (2 * Math.sqrt(v.amax * v.b)));
    const g = Math.max(0.1, gap);
    let a = v.amax * (1 - Math.pow(v.v / v0, 4) - (gap === Infinity ? 0 : (ss / g) ** 2));
    return Math.max(-9, a);
  }

  /** Can vehicle v (at distance d from the stop line) enter movement mv now? */
  canEnter(v: Veh, mv: Movement, d: number): boolean {
    const t = this.t, n = mv.node;
    if (n.signal) {
      const st = armState(n.signal, mv.inArm, t);
      if (st === 'R') return false;
      // yellow: go if you cannot stop; a turning driver already waiting at the line also goes ("sneaker")
      if (st === 'Y' && (v.v * v.v) / (2 * 3.5) < d - 0.5 && !(mv.turn !== 'T' && d < 4 && v.waitT > 2)) return false;
    }
    v.pedOnly = false;
    for (const c of mv.conflicts) for (const o of c.veh) if (o.s < c.poly.len - 1.5) return false;
    const breakTie = v.waitT > 14;
    if (!breakTie) {
      for (const c of mv.conflicts) {
        if (!this.yieldsTo(mv, c)) continue;
        if (n.signal && armState(n.signal, c.inArm, t) === 'R') continue;
        const L = c.from;
        for (let i = 0; i < Math.min(3, L.veh.length); i++) {
          const o = L.veh[i];
          if (o.next !== c) continue;
          const dd = L.poly.len - o.s;
          if (dd > 70) break;
          const tc = v.cls === 'bike' ? 2.5 : n.signal ? 4 : 5;
          if (o.v > 1.2 && dd / o.v < tc) return false;
          if (o.v <= 1.2 && dd < 4 && o.waitT < v.waitT) return false;
        }
      }
    }
    // keep the box clear: need room on the target lane
    // keep the box clear: only when the exit lane is backed up (slow or stopped traffic near its start)
    const tl = mv.to, last = tl.veh[tl.veh.length - 1];
    let room = last ? (last.v > 3 ? Infinity : last.s - last.len) : tl.poly.len;
    if (room !== Infinity) for (const im of this.movesIn.get(tl) ?? []) for (const o of im.veh) room -= o.len + 1.5;
    if (room < v.len + 1 && tl.poly.len > v.len + 4) { this.node.get(n)!.blockedBox += 1; return false; }
    // pedestrians on the crossings this movement passes (only those on the carriageway part)
    for (const cw of mv.crosswalks) if (cw.peds.size) {
      const sc = mv.cwPos.get(cw) ?? cw.poly.len / 2;
      for (const p of cw.peds as Set<Ped>) {
        if (p.waiting || p.s < 1.2 || p.s > cw.poly.len - 1.2) continue; // still on the kerb
        const dd = p.s - sc, fwd = p.path[p.pi].fwd;
        const towards = (fwd && dd < 0) || (!fwd && dd > 0);
        if (Math.abs(dd) < 2.5 || (towards && Math.abs(dd) < 2.5 + p.v0 * 2.5)) { v.pedOnly = true; return false; }
      }
    }
    return true;
  }

  /** Does movement a have to give way to movement c? */
  yieldsTo(a: Movement, c: Movement): boolean {
    const n = a.node;
    if (n.signal) {
      // permissive left turns yield to opposing through / right; turning vehicles yield to through cyclists
      if (a.turn === 'L' && c.turn !== 'L' && Math.abs(Math.abs(a.inArm.angle - c.inArm.angle) - Math.PI) < 0.8) return true;
      if (a.turn !== 'T' && c.bike && c.turn === 'T' && !a.bike) return true;
      return false;
    }
    const ra = a.inArm.link.rank, rc = c.inArm.link.rank;
    if (rc !== ra) return rc > ra;
    if (a.inArm.link.name === c.inArm.link.name) return a.turn === 'L' && c.turn !== 'L';
    // yield to the right: c approaches from the right of a's heading
    const h = a.inArm.angle + Math.PI; // heading of a (towards node) as angle
    let rel = c.inArm.angle - h;
    while (rel > Math.PI) rel -= 2 * Math.PI;
    while (rel < -Math.PI) rel += 2 * Math.PI;
    return rel < 0;
  }

  stepVehicles(dt: number) {
    // 1) accelerations
    for (const lane of this.m.lanes) {
      const vs = lane.veh;
      for (let i = 0; i < vs.length; i++) {
        const v = vs[i];
        const vmax = lane.vmax;
        let gap = Infinity, dv = 0;
        if (i > 0) { const L = vs[i - 1]; gap = L.s - L.len - v.s; dv = v.v - L.v; }
        // own stop (bus stop / delivery)
        const st = v.stops[0];
        if (st && st.dir === v.route[v.ri]) {
          const g = st.s - v.s;
          if (g > -1 && g < gap) { gap = Math.max(0.1, g + v.s0 * 0.9); dv = v.v; }
        }
        if (v.dwell > 0) { v.a = -9; continue; }
        if (i === 0) {
          const d = lane.poly.len - v.s;
          if (!lane.to.gate && d < 90) {
            const mv = v.next;
            let ok = false;
            if (mv) {
              if (v.committed) ok = true;
              else {
                ok = this.canEnter(v, mv, d);
                if (ok && d < Math.max(3, (v.v * v.v) / (2 * 2.2) + 2)) v.committed = true;
              }
            }
            let g2: number, dv2: number;
            if (!mv || !ok) { g2 = d - 0.5; dv2 = v.v; }
            else {
              const L = mv.veh[mv.veh.length - 1];
              if (L) { g2 = d + L.s - L.len; dv2 = v.v - L.v; }
              else {
                const T = mv.to.veh[mv.to.veh.length - 1];
                g2 = T ? d + mv.poly.len + T.s - T.len : Infinity; dv2 = T ? v.v - T.v : 0;
                // slow down for turns
                if (mv.turn !== 'T') { const vt = mv.turn === 'R' ? 4.5 : 6; if (v.v > vt) { const ga = d + 2; const need = (v.v * v.v - vt * vt) / (2 * ga); if (need > 0.5) { g2 = Math.min(g2, ga + 4); dv2 = Math.max(dv2, v.v - vt); } } }
              }
            }
            if (g2 < gap) { gap = g2; dv = dv2; }
          }
        }
        v.a = this.idm(v, vmax, gap, dv);
      }
    }
    for (const mv of this.m.moves) {
      const vs = mv.veh;
      for (let i = 0; i < vs.length; i++) {
        const v = vs[i];
        let gap = Infinity, dv = 0;
        if (i > 0) { const L = vs[i - 1]; gap = L.s - L.len - v.s; dv = v.v - L.v; }
        else {
          const T = mv.to.veh[mv.to.veh.length - 1];
          if (T) { gap = mv.poly.len - v.s + T.s - T.len; dv = v.v - T.v; }
        }
        const vt = mv.turn === 'T' ? mv.from.vmax : mv.turn === 'R' ? 4.5 : 6;
        v.a = this.idm(v, Math.min(mv.from.vmax, vt / Math.max(0.5, v.v0)), gap, dv);
      }
    }
    // 2) integrate & transfer
    const moved: Veh[] = [];
    for (const v of this.vehs) {
      if (v.dead || (!v.lane && !v.mv)) continue;
      if (v.dwell > 0) {
        v.dwell -= dt; v.v = 0;
        if (v.dwell <= 0) { v.dwell = 0; v.stops.shift(); }
        continue;
      }
      const nv = Math.max(0, v.v + v.a * dt);
      const ds = nv <= 0 ? (v.v * v.v) / (-2 * Math.min(-0.01, v.a)) : (v.v + nv) * 0.5 * dt;
      v.v = nv; v.s += Math.max(0, Math.min(ds, 40 * dt));
      if (v.v < 0.3) v.stoppedT += dt; else v.stoppedT = 0;
      if (v.lane && !v.committed && v.v < 0.5) v.waitT += dt; else if (v.v > 2) v.waitT = 0;
      // stop reached
      const st = v.stops[0];
      if (st && v.lane && st.dir === v.route[v.ri] && v.s >= st.s - 1.5 && v.v < 0.6) {
        if (st.kind === 'bus') {
          const bs = ((v as Veh & { busStops?: BusStopRT[] }).busStops ?? []).find((x) => x.dl === st.dir && Math.abs(x.s - st.s) < 0.1);
          const board = bs ? Math.min(40, bs.waiting) : 0;
          const alight = poisson(this.r, 4 * this.prof('ped') * this.d.pedScale);
          if (bs) bs.waiting = Math.max(0, bs.waiting - board);
          v.dwell = 8 + 2.2 * Math.max(board, alight) + 0.0;
          if (bs?.anchor) for (let k = 0; k < alight; k++) this.spawnPed(bs.anchor);
        } else {
          v.dwell = st.dwell;
          if (v.lane.parkingRight) { this.parkOff(v); continue; }
        }
        v.s = Math.min(v.s, st.s);
      }
      // delay accounting
      if (v.lane) {
        const vf = v.lane.vmax * v.v0;
        const d = v.lane.poly.len - v.s;
        if (!v.lane.to.gate && d < 80) this.node.get(v.lane.to)!.delay += dt * Math.max(0, 1 - v.v / Math.max(1, vf));
        v.free += (dt * v.v) / Math.max(1, vf);
      } else v.free += dt;
      moved.push(v);
    }
    for (const v of moved) this.transfer(v);
    // keep arrays sorted (leader first)
    for (const l of this.m.lanes) if (l.veh.length > 1) l.veh.sort((a, b) => b.s - a.s);
    for (const mv of this.m.moves) if (mv.veh.length > 1) mv.veh.sort((a, b) => b.s - a.s);
    this.vehs = this.vehs.filter((v) => !v.dead);
  }

  transfer(v: Veh) {
    for (let guard = 0; guard < 4; guard++) {
      if (v.lane) {
        const lane = v.lane;
        if (v.s < lane.poly.len) return;
        if (lane.to.gate) {
          this.removeFromLane(v);
          this.finishTrip(v);
          return;
        }
        const mv = v.next;
        if (!mv) { v.s = lane.poly.len - 0.01; v.v = 0; return; }
        const nst = this.node.get(lane.to)!;
        nst.n += 1;
        this.removeFromLane(v);
        v.mv = mv; v.lane = null; v.s -= lane.poly.len; v.committed = false; v.waitT = 0;
        mv.veh.push(v);
        // travel-time stats for the dlink just left
        const dl = v.route[v.ri];
        const ds = this.dl.get(dl)!;
        ds.tSum += this.t - ((v as Veh & { tEnter?: number }).tEnter ?? this.t); ds.n += 1;
      } else if (v.mv) {
        const mv = v.mv;
        if (v.s < mv.poly.len) return;
        mv.veh.splice(mv.veh.indexOf(v), 1);
        v.s -= mv.poly.len;
        v.mv = null;
        v.ri += 1;
        const L = mv.to;
        v.lane = L;
        L.veh.push(v);
        (v as Veh & { tEnter?: number }).tEnter = this.t;
        this.countDl(v, v.route[v.ri]);
        this.pickNext(v);
      } else return;
    }
  }

  countDl(v: Veh, dl: DLink) {
    const sig = dl.to.signal;
    if (sig?.adaptive && v.cls !== 'bike') {
      const arm = dl.to.arms.find((a) => a.link === dl.link && a.inLanes.length && a.inLanes[0].dir === dl.dir);
      if (arm) sig.arrivals.set(arm, (sig.arrivals.get(arm) ?? 0) + (v.cls === 'bus' ? 2 : 1));
    }
    const ds = this.dl.get(dl);
    if (!ds) return;
    ds.veh += 1; ds.persons += v.persons;
    if (v.cls === 'bus') ds.bus += 1; else if (v.cls === 'bike') ds.bike += 1; else if (v.cls === 'delivery') ds.delivery += 1;
  }

  removeFromLane(v: Veh) {
    const l = v.lane!;
    const i = l.veh.indexOf(v);
    if (i >= 0) l.veh.splice(i, 1);
  }

  parkOff(v: Veh) {
    this.removeFromLane(v);
    (v as Veh & { parkLane?: Lane }).parkLane = v.lane!;
    v.lane = null;
    this.parked.push(v);
  }

  stepParked(dt: number) {
    for (const v of this.parked) {
      v.dwell -= dt;
      if (v.dwell > 0) continue;
      const lane = (v as Veh & { parkLane?: Lane }).parkLane!;
      // merge back when there is a gap
      const behind = lane.veh.find((o) => o.s < v.s);
      const ahead = [...lane.veh].reverse().find((o) => o.s > v.s);
      const okB = !behind || v.s - v.len - behind.s > 6 + behind.v * 1.2;
      const okA = !ahead || ahead.s - ahead.len - v.s > 3;
      if (okB && okA) { v.stops.shift(); v.dwell = 0; v.lane = lane; v.v = 0; lane.veh.push(v); lane.veh.sort((a, b) => b.s - a.s); this.pickNext(v); }
    }
    this.parked = this.parked.filter((v) => !v.lane);
  }

  finishTrip(v: Veh) {
    v.dead = true;
    if (v.cls === 'bike') { this.trips.bikes++; return; }
    const tt = this.t - v.born;
    this.trips.veh++; this.trips.persons += v.persons;
    this.trips.delay += Math.max(0, tt - v.free);
  }

  laneChanges(dt: number) {
    for (const v of this.vehs) {
      if (v.lane && !v.next && v.route[v.ri + 1] && v.stoppedT > 20) {
        // stuck: reroute from here, or give up after a long wait
        const r = this.route(v.route[v.ri], v.dest, v.cls);
        if (r) { v.route = [...v.route.slice(0, v.ri), ...r]; this.pickNext(v); }
        if (v.stoppedT > 90 && !v.next) { this.removeFromLane(v); v.dead = true; this.spawnFail++; continue; }
      }
      if (!v.lane || v.committed || v.dwell > 0) continue;
      v.lcT -= dt;
      if (v.lcT > 0) continue;
      v.lcT = 0.5 + 0.3 * this.r();
      const lane = v.lane, dl = v.route[v.ri];
      const siblings = (v.cls === 'bike' && lane.kind === 'bike' ? dl.bike : dl.motor).filter((l) => l !== lane && this.laneOk(l, v.cls) && Math.abs(l.idx - lane.idx) === 1);
      if (!siblings.length) continue;
      const nx = v.route[v.ri + 1];
      const serves = (l: Lane) => !nx || l.moves.some((mv) => this.mvToDl(mv) === nx && this.laneOk(mv.to, v.cls) && (v.cls === 'bike' || !mv.bike));
      const mandatory = !v.next && !!nx;
      const i = lane.veh.indexOf(v);
      const leader = i > 0 ? lane.veh[i - 1] : null;
      const blocked = leader && (leader.dwell > 0 || (leader.v < 0.5 && leader.stoppedT > 4 && lane.poly.len - leader.s > 15)) && leader.s - v.s < 40;
      const slowLeader = leader && leader.v < 0.5 * lane.vmax && leader.s - v.s < 25 && v.v < 0.6 * lane.vmax;
      const wantBus = v.cls === 'bus' && lane.kind !== 'bus';
      if (!mandatory && !blocked && !slowLeader && !wantBus && !(lane.kind === 'bus' && v.cls !== 'bus' && this.busLaneActive)) continue;
      // target lanes ordered by preference
      let targets = siblings;
      if (mandatory) {
        const good = dl.motor.filter(serves);
        if (!good.length) continue;
        const dir = Math.sign(good[0].idx - lane.idx);
        targets = siblings.filter((l) => Math.sign(l.idx - lane.idx) === dir);
      } else targets = siblings.filter(serves);
      if (wantBus) targets = targets.filter((l) => l.kind === 'bus').concat(targets.filter((l) => l.kind !== 'bus'));
      for (const tl of targets) {
        const s2 = (v.s * tl.poly.len) / lane.poly.len;
        let ahead: Veh | null = null, behind: Veh | null = null;
        for (const o of tl.veh) { if (o.s >= s2) ahead = o; else { behind = o; break; } }
        const d = lane.poly.len - v.s;
        const relax = mandatory && d < 30 ? 0.5 : 1;
        const ga = ahead ? ahead.s - ahead.len - s2 : Infinity;
        const gb = behind ? s2 - v.len - behind.s : Infinity;
        if (ga < Math.max(1.5, 0.6 * v.v) * relax) continue;
        if (gb < Math.max(2, behind ? behind.v * 0.9 : 0) * relax) continue;
        if (!mandatory && !wantBus && leader && ahead && ahead.s - s2 < leader.s - v.s + 5) continue; // no gain
        // perform change
        this.removeFromLane(v);
        // visual lateral displacement (travel-left frame of the new lane), decays to 0
        v.lat += (lane.dir === 'ab' ? 1 : -1) * (lane.off - tl.off);
        v.lane = tl; v.s = s2;
        tl.veh.push(v); tl.veh.sort((a, b) => b.s - a.s);
        this.pickNext(v);
        break;
      }
    }
    for (const v of this.vehs) v.lat *= Math.exp(-dt * 2.5);
  }

  // ============ pedestrians ============
  spawnPed(origin: Anchor, bike = false, dest?: Anchor) {
    const d = dest ?? this.pickDest(origin);
    if (!d) return;
    const path = this.pedPath(origin, d);
    if (!path) return;
    const v0 = bike ? 3.5 + this.r() : Math.max(0.7, Math.min(1.9, 1.34 + 0.26 * normal(this.r)));
    const p: Ped = { id: this.nextId++, path: path.path, pi: 0, s: path.s0, endS: path.s1, v0, lat: (this.r() - 0.5), wait: 0, waiting: false, bike, born: this.t, dest: d };
    path.path[0].e.peds.add(p);
    this.edge.get(path.path[0].e)!.passes++;
    this.peds.push(p);
  }

  spawnSidewalkBike(from: MNode, to: MNode) {
    const o = this.anchors.find((a) => a.kind === 'gate' && (a.edge.a.node === from || a.edge.b.node === from));
    const d = this.anchors.find((a) => a.kind === 'gate' && (a.edge.a.node === to || a.edge.b.node === to));
    if (o && d) this.spawnPed(o, true, d);
  }

  pickDest(o: Anchor): Anchor | undefined {
    const N = this.m.pedNodes.length, D = this.pedDist;
    return pick(this.r, this.anchors, (a) => {
      if (a === o) return 0;
      const dd = Math.min(D[o.edge.a.id * N + a.edge.a.id], D[o.edge.b.id * N + a.edge.b.id], D[o.edge.a.id * N + a.edge.b.id], D[o.edge.b.id * N + a.edge.a.id]);
      if (!isFinite(dd) || (a.edge === o.edge && Math.abs(a.s - o.s) < 30)) return 0;
      return a.att * Math.exp(-dd / 450);
    });
  }

  pedPath(o: Anchor, d: Anchor): { path: { e: PedEdge; fwd: boolean }[]; s0: number; s1: number } | null {
    if (o.edge === d.edge) return { path: [{ e: o.edge, fwd: d.s >= o.s }], s0: o.s, s1: d.s };
    const N = this.m.pedNodes.length, D = this.pedDist, Nx = this.pedNext;
    let best = Infinity, bo: PedNode | null = null, bd: PedNode | null = null;
    for (const [on, oc] of [[o.edge.a, o.s], [o.edge.b, o.edge.poly.len - o.s]] as [PedNode, number][])
      for (const [dn, dc] of [[d.edge.a, d.s], [d.edge.b, d.edge.poly.len - d.s]] as [PedNode, number][]) {
        const c = oc + D[on.id * N + dn.id] + dc;
        if (c < best) { best = c; bo = on; bd = dn; }
      }
    if (!bo || !bd || !isFinite(best)) return null;
    const path: { e: PedEdge; fwd: boolean }[] = [{ e: o.edge, fwd: bo === o.edge.b }];
    let cur = bo;
    let guard = 0;
    while (cur !== bd && guard++ < 500) {
      const nx = this.m.pedNodes[Nx[cur.id * N + bd.id]];
      const e = cur.edges.find((x) => (x.a === cur && x.b === nx) || (x.b === cur && x.a === nx))!;
      path.push({ e, fwd: e.a === cur });
      cur = nx;
    }
    path.push({ e: d.edge, fwd: d.edge.a === bd });
    return { path, s0: o.s, s1: d.s };
  }

  spawnPeds(dt: number) {
    const k = this.prof('ped') * this.d.pedScale * dt / 3600;
    for (const a of this.anchors) if (a.gen > 0 && this.r() < a.gen * k) this.spawnPed(a);
  }

  weidmann(rho: number): number {
    if (rho <= 0.05) return 1;
    if (rho >= 5.4) return 0.04;
    return Math.max(0.04, 1 - Math.exp(-1.913 * (1 / rho - 1 / 5.4)));
  }

  stepPeds(dt: number) {
    const dens = new Map<PedEdge, number>();
    for (const e of this.m.pedEdges) {
      if (!e.peds.size) continue;
      let w = 0;
      for (const p of e.peds as Set<Ped>) w += p.bike ? 2 : 1;
      dens.set(e, w / e.area);
    }
    for (const p of this.peds) {
      if (p.dead) continue;
      const step = p.path[p.pi];
      const e = step.e;
      const rho = dens.get(e) ?? 0;
      const f = e.kind === 'crosswalk' ? Math.max(0.5, this.weidmann(rho)) : this.weidmann(rho);
      if (p.bike && f < 0.6 && !p.slowed) { p.slowed = true; this.edge.get(e)!.bikeConflicts++; }
      const v = p.v0 * f;
      const last = p.pi === p.path.length - 1;
      const target = last ? p.endS : step.fwd ? e.poly.len : 0;
      // waiting at a crosswalk?
      if (p.waiting) {
        const nx = p.path[p.pi + 1].e;
        if (this.mayCross(p, nx)) { p.waiting = false; const cs = this.cw.get(nx); if (cs) { cs.wait += p.wait; cs.n++; } }
        else { p.wait += dt; continue; }
      }
      const dist = Math.abs(target - p.s), adv = v * dt;
      if (adv < dist) { p.s += Math.sign(target - p.s) * adv; continue; }
      // reached end of this edge
      p.s = target;
      if (last) { this.finishPed(p); continue; }
      const nx = p.path[p.pi + 1];
      if (nx.e.kind === 'crosswalk' && !this.mayCross(p, nx.e)) { p.waiting = true; p.wait = 0; continue; }
      e.peds.delete(p);
      p.pi++; p.s = nx.fwd ? 0 : nx.e.poly.len; p.slowed = false;
      nx.e.peds.add(p);
      this.edge.get(nx.e)!.passes++;
    }
    this.peds = this.peds.filter((p) => !p.dead);
  }

  mayCross(p: Ped, cw: PedEdge): boolean {
    const arm = cw.arm!, n = arm.node;
    const L = cw.poly.len;
    if (n.signal) {
      const rem = pedGreen(n.signal, cw, this.t);
      // start only if the remaining green lets you finish (walking 1.2 m/s); stragglers go if already waiting long
      return rem >= Math.min(L / 1.2, 12) || (rem > 2 && p.wait > 60);
    }
    // zebra: wait for approaching vehicles that cannot stop comfortably, and let a driver who has been
    // waiting at the line go once the crossing is clear (drivers in practice push through gaps in the stream)
    for (const ln of arm.inLanes) {
      for (const v of ln.veh.slice(0, 2)) {
        const d = ln.poly.len - v.s;
        if (d < 4 + (v.v * v.v) / (2 * 2.5) && v.v > 0.8) return false;
        if (v.committed && d < 8) return false;
        if (d < 5 && v.pedOnly && v.waitT > 4 + 4 * this.r()) return false;
      }
    }
    for (const mv of this.cwMoves.get(cw) ?? []) {
      const L = mv.from, v = L.veh[0];
      if (v && v.next === mv && v.pedOnly && L.poly.len - v.s < 5 && v.waitT > 4 + 4 * this.r()) return false;
    }
    for (const mv of this.cwMoves.get(cw) ?? []) if (mv.veh.length) return false;
    return true;
  }

  finishPed(p: Ped) {
    p.dead = true;
    p.path[p.pi].e.peds.delete(p);
    if (p.dest.kind === 'bus' && p.dest.stop) p.dest.stop.waiting++;
    this.trips.peds++;
  }

  // ============ main step ============
  stepSignals() {
    for (const n of this.m.nodes) {
      const sig = n.signal;
      if (!sig?.adaptive) continue;
      const k = Math.floor((this.t + sig.offset) / sig.cycle);
      if (k === sig.lastCycle) continue;
      if (sig.lastCycle >= 0) {
        adaptSignal(sig, (a) => a.inLanes.reduce((s, l) => s + (l.kind === 'bike' ? 0 : l.veh.filter((v) => v.v < 2).length), 0));
        computePedSignals(sig, this.m.moves.filter((mv) => mv.node === n));
      }
      sig.lastCycle = k;
    }
  }

  step(dt = DT) {
    this.t += dt;
    this.stepSignals();
    this.spawnVehicles(dt);
    this.spawnPeds(dt);
    this.laneChanges(dt);
    this.stepVehicles(dt);
    this.stepParked(dt);
    this.stepPeds(dt);
    this.sampleAcc += dt;
    if (this.sampleAcc >= 1) { this.sample(this.sampleAcc); this.sampleAcc = 0; }
    this.routeAcc += dt;
    if (this.routeAcc >= 30) { this.routeAcc = 0; this.updateTravelTimes(); }
  }

  sample(dt: number) {
    for (const l of this.m.lanes) {
      const st = this.lane.get(l)!;
      let q = 0;
      if (!l.to.gate && l.veh.length) {
        const first = l.veh[0];
        if (l.poly.len - first.s < 12 && first.v < 2) {
          q = l.poly.len - first.s + first.len;
          for (let i = 1; i < l.veh.length; i++) { const v = l.veh[i]; if (v.v > 2 || l.veh[i - 1].s - l.veh[i - 1].len - v.s > 12) break; q = l.poly.len - v.s + v.len; }
        }
      }
      st.qMax = Math.max(st.qMax, q); st.qSum += q; st.samples++;
    }
    for (const e of this.m.pedEdges) {
      const st = this.edge.get(e)!;
      const n = e.peds.size;
      st.pedSec += n * dt;
      if (n) { const rho = n / e.area; st.rhoMax = Math.max(st.rhoMax, rho); st.rhoSum += rho; }
      st.samples++;
      const cs = this.cw.get(e);
      if (cs) {
        let w = 0;
        for (const p of this.peds) if (p.waiting && p.path[p.pi + 1]?.e === e) w++;
        cs.maxQueue = Math.max(cs.maxQueue, w);
      }
    }
  }

  updateTravelTimes() {
    for (const d of this.m.dlinks) {
      const st = this.dl.get(d)!;
      // live estimate: free time plus current queue on the approach
      let q = 0;
      for (const l of d.motor) { let qq = 0; for (const v of l.veh) if (v.v < 2) qq++; q = Math.max(q, qq); }
      const est = d.ttFree + q * 2.2;
      d.tt = 0.6 * d.tt + 0.4 * est;
      void st;
    }
  }

  // ============ results ============
  hours(): number { return Math.max(1e-6, (this.t - this.statT0) / 3600); }
}

function len(r: DLink[]) { return r.reduce((s, d) => s + d.len, 0); }
export { at };
