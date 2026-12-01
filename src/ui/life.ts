// Street life for the map: cars on the assignment's routes, buses on their lines, trams on the light rail,
// cyclists along streets and pedestrians on walking trips. Purely illustrative.
import { mkPoly, offset, reverse, cut, at, bezier, type Pt, type Poly } from '../engine/geom';
import type { Block, Seg, Strip, StreetSet, StreetId } from '../model/block';
import { stripOffsets, isGarage } from '../model/block';
import type { Result, Arc } from '../model/assign';
import { baseGraph, allPairs, doors, routeWalk, reanchor, snap, type Anchor, type Graph } from '../model/walk';
import { Traffic, Walkers, Riders, rand, poissonDue, type Leg, type Veh } from './particles';
import { person, COL } from './draw';
import type { BaseMap } from './basemap';

/** Half the carriageway at a junction: lane legs stop this far from the node. */
export function junctionRadius(B: Block, stripsOf: (s: Seg) => Strip[], node: string): number {
  if (B.gates.has(node)) return 0;
  const segs = B.segs.filter((s) => s.a === node || s.b === node);
  if (segs.length < 2) return 0;
  return Math.max(0, ...segs.map((s) => {
    const ss = stripsOf(s);
    const side = (ss[0]?.kind === 'sidewalk' ? ss[0].width : 0) + (ss[ss.length - 1]?.kind === 'sidewalk' ? ss[ss.length - 1].width : 0);
    return (ss.reduce((a, x) => a + x.width, 0) - side) / 2;
  }));
}

interface LegKey { leg: Leg; arc: string }

export class Life {
  traffic = new Traffic(); walkers = new Walkers(); riders = new Riders();
  private legs = new Map<string, Leg>();
  private conns = new Map<string, Leg>();
  private radius = new Map<string, number>();
  private res: Result | null = null;
  private G: Graph; private D: Float64Array; private anchors: Anchor[] = [];
  pedRate = 0.9; // walking trips started per second (illustration density)
  carScale = 1;
  /** light rail state (street settings), for trams */
  set: Record<StreetId, StreetSet> | null = null;
  private tramClock = new Map<string, number>();
  /** people waiting on each platform */
  waiting = 0;
  /** counters for the live panel */
  count = { trams: 0, alighted: 0 };
  /** called for every car spawned on an assignment route (e.g. to follow garage trips) */
  onCar: ((r: Result['routes'][number], v: Veh) => void) | null = null;

  constructor(private B: Block, private stripsOf: (seg: Seg) => Strip[]) {
    this.G = baseGraph(B);
    this.D = allPairs(this.G);
    this.setWalkAnchors();
  }
  /** Use another walking network (question 3 adds passages). */
  setWalkGraph(G: Graph, D: Float64Array, extra: Anchor[] = []) { this.G = G; this.D = D; this.setWalkAnchors(extra); }
  get walkGraph() { return { G: this.G, D: this.D }; }
  private setWalkAnchors(extra: Anchor[] = []) {
    const B = this.B, G = this.G;
    const homes = doors(B, G).map((d) => reanchor(G, d.p));
    const stops = B.raw.busStops.map((s) => reanchor(G, s.p));
    const ends = G.nodes.filter((n) => n.gate).map((n) => reanchor(G, n.p));
    this.anchors = [...homes, ...homes, ...stops, ...stops, ...ends, ...ends, ...ends, ...extra, ...extra];
  }
  randomAnchor(): Anchor { return this.anchors[Math.floor(rand() * this.anchors.length)]; }

  setResult(r: Result) { this.res = r; this.legs.clear(); this.conns.clear(); this.radius.clear(); this.traffic.clear(); }
  /** Geometry changed without a new traffic result (e.g. a lane moved). */
  refresh() { this.legs.clear(); this.conns.clear(); this.radius.clear(); this.traffic.clear(); }

  rad(node: string) {
    let r = this.radius.get(node);
    if (r === undefined) { r = this.B.nodes.has(node) ? junctionRadius(this.B, this.stripsOf, node) : 0; this.radius.set(node, r); }
    return r;
  }

  /** The lane leg of an arc for a strip kind, trimmed to the junctions' stop lines. */
  private leg(a: Arc, kind: 'car' | 'bus' | 'tram'): LegKey | null {
    const res = this.res!;
    if (isGarage(a.seg)) {
      const key = `${a.id}:g`;
      let l = this.legs.get(key);
      if (!l) { const p = a.seg.poly; l = { poly: mkPoly(cut(p, this.rad(a.from), p.len - this.rad(a.to))) }; this.legs.set(key, l); }
      return { leg: l, arc: key };
    }
    const ss = this.stripsOf(a.seg), offs = stripOffsets(ss);
    let i = kind === 'tram' ? ss.findIndex((s) => s.kind === 'lrt' && s.dir === a.dir) : kind === 'bus' ? ss.findIndex((s) => s.kind === 'bus' && s.dir === a.dir) : -1;
    if (kind === 'tram' && i < 0) return null;
    if (i < 0) {
      const lanes = ss.map((s, k) => ({ s, k })).filter(({ s }) => s.kind === 'lane' && (s.dir === a.dir || s.dir === 'both'));
      if (!lanes.length) return null;
      i = lanes[Math.floor(rand() * lanes.length)].k;
    }
    const key = `${a.id}:${i}`;
    let l = this.legs.get(key);
    if (!l) {
      const o = offset(a.seg.poly.pts, offs[i]);
      const full = mkPoly(a.dir === 'back' ? reverse(o) : o);
      const p = mkPoly(cut(full, this.rad(a.from), full.len - this.rad(a.to)));
      const ap = res.appr.get(a), C = this.B.cfg.assumptions.cycle;
      l = { poly: p, red: kind !== 'tram' && ap?.signal ? (t: number) => { const tau = t % C; return !(tau >= ap.start! && tau < ap.start! + ap.g); } : undefined };
      this.legs.set(key, l);
    }
    return { leg: l, arc: key };
  }
  /** Lane legs joined by curved connectors through the junctions. */
  route(arcs: Arc[], kind: 'car' | 'bus' | 'tram'): Leg[] {
    const ks = arcs.map((a) => this.leg(a, kind));
    if (ks.some((k) => !k)) return [];
    const out: Leg[] = [];
    ks.forEach((k, j) => {
      if (j > 0) {
        const prev = ks[j - 1]!, key = `${prev.arc}>${k!.arc}`;
        let c = this.conns.get(key);
        if (!c) {
          const p0 = prev.leg.poly, p1 = k!.leg.poly;
          const a0 = at(p0, p0.len), a1 = at(p1, 0);
          const gap = Math.hypot(a1.x - a0.x, a1.y - a0.y);
          const pts = gap < 0.5 ? [[a0.x, a0.y], [a1.x, a1.y]] as Pt[] : bezier(a0, a1, Math.max(4, Math.ceil(gap / 2)));
          c = { poly: mkPoly(pts), conn: true };
          this.conns.set(key, c);
        }
        out.push(c);
      }
      out.push(k!.leg);
    });
    return out;
  }
  /** Lane legs of a path of nodes (for buses and trams). */
  arcsOf(path: string[], pred: (a: Arc) => boolean = () => true): Arc[] {
    const arcs: Arc[] = [];
    for (let i = 1; i < path.length; i++) { const a = this.res!.net.arcs.find((x) => x.from === path[i - 1] && x.to === path[i] && pred(x)); if (a) arcs.push(a); }
    return arcs;
  }

  step(dt: number) {
    const res = this.res;
    if (res) {
      // cars on routes, in proportion to the assigned demand
      for (const r of res.routes) if (poissonDue((r.v / 3600) * this.carScale, dt)) {
        const v = this.traffic.add(this.route(r.arcs, 'car'), 'car', 8 + rand() * 3);
        if (v && this.onCar) this.onCar(r, v);
      }
      // buses
      for (const line of this.B.cfg.busLines) {
        const b = res.buses.find((x) => x.name === line.name);
        if (!b?.ok || !poissonDue(line.perHour / 3600, dt)) continue;
        const arcs = this.arcsOf(line.path, (x) => x.bus || x.lanes > 0);
        const legs = this.route(arcs, 'bus');
        if (!legs.length) continue;
        const ai = arcs.findIndex((a) => a.seg.street !== 'arm');
        const li = ai >= 0 ? ai * 2 : -1; // legs alternate lane / connector
        this.traffic.add(legs, 'bus', 7, li >= 0 && li < legs.length ? { stopAt: { i: li, s: legs[li].poly.len * 0.45, wait: 10 + rand() * 15 } } : {});
      }
      // cyclists along each street, both directions
      for (const st of this.B.streets) {
        const f = res.streets[st];
        for (const back of [false, true]) if (poissonDue(f.bikes / 2 / 3600, dt)) this.riders.add(this.bikeLine(st, back));
      }
      this.trams(dt);
    }
    // walkers
    if (poissonDue(this.pedRate, dt) && this.anchors.length > 1) {
      const a = this.randomAnchor();
      let b = this.randomAnchor();
      if (Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) < 40) b = this.randomAnchor();
      const r = routeWalk(this.G, this.D, a, b, rand);
      this.walkers.add(r.pts, r.stops);
    }
    this.traffic.step(dt); this.walkers.step(dt); this.riders.step(dt);
  }

  // ---------------- light rail ----------------
  private stationOf() {
    for (const st of this.B.streets) {
      const c = this.B.cfg.streets[st], L = c.lrt;
      if (L && this.set?.[st]?.lrt) return { st, c, L, f: this.res!.lrt[st] };
    }
    return null;
  }
  private trams(dt: number) {
    const S = this.stationOf();
    if (!S || !S.f) return;
    const { L, f } = S, h = (this.set![S.st].lrtHeadway ?? L.headway) * 60;
    // people walking to the station, in proportion to boardings
    if (poissonDue((f.on / 3600) * 0.5, dt)) {
      const a = this.randomAnchor(), corner = this.platformExit(S);
      if (corner) { const r = routeWalk(this.G, this.D, a, corner, rand); this.walkers.add(r.pts, r.stops, COL.tram, () => { this.waiting++; }); }
    }
    for (const dir of ['fwd', 'back'] as const) {
      const t = (this.tramClock.get(dir) ?? (dir === 'fwd' ? h * 0.3 : h * 0.8)) - dt;
      this.tramClock.set(dir, t > 0 ? t : t + h);
      if (t > 0) continue;
      const path = dir === 'fwd' ? L.path : [...L.path].reverse();
      const arcs = this.tramArcs(path);
      const legs = this.route(arcs as Arc[], 'tram');
      if (!legs.length) continue;
      const si = arcs.findIndex((a) => a.seg.id === L.station.seg);
      const li = si * 2, sp = Math.min(L.station.s! + L.station.len, arcs[si]?.seg.len ?? 0);
      const leg = legs[li], s = leg ? Math.max(5, Math.min(leg.poly.len - 1, (arcs[si].dir === 'fwd' ? sp : arcs[si].seg.len - L.station.s!) - this.rad(arcs[si].from))) : 0;
      const off = Math.round((f.off / 2 / f.perHour) * 0.5);
      this.traffic.add(legs, 'tram', 11, {
        len: L.vehLen, col: L.color, ignoreRed: true,
        stopAt: leg ? { i: li, s, wait: L.dwell, onArrive: () => { this.alight(S, off); this.count.trams++; }, onLeave: () => { this.waiting = Math.max(0, this.waiting - Math.round((f.on / 2 / f.perHour) * 0.5)); } } : undefined,
      });
    }
  }
  /** Tram arcs: the street's segments in the path (and the arms beyond), built from the network geometry. */
  private tramArcs(path: string[]): Arc[] {
    const out: Arc[] = [];
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1], b = path[i];
      const seg = this.B.segs.find((s) => (s.a === a && s.b === b) || (s.a === b && s.b === a));
      if (!seg) continue;
      const dir = seg.a === a ? 'fwd' : 'back';
      out.push({ id: `lrt:${seg.id}:${dir}`, seg, dir, from: a, to: b, lanes: 0, bus: false, parking: false, t0: 0, group: 'lrt' });
    }
    return out;
  }
  private platformExit(S: NonNullable<ReturnType<Life['stationOf']>>): Anchor | null {
    const p = S.L.station.p;
    return p ? snap(this.G, p, ['sidewalk']) : null;
  }
  private alight(S: NonNullable<ReturnType<Life['stationOf']>>, n: number) {
    const from = this.platformExit(S), p = S.L.station.p;
    if (!from || !p) return;
    for (let i = 0; i < n; i++) {
      const b = this.randomAnchor(), r = routeWalk(this.G, this.D, from, b, rand);
      this.walkers.add([[p[0] + (rand() - 0.5) * 4, p[1] + (rand() - 0.5) * 4], ...r.pts], r.stops.map((x) => ({ ...x, s: x.s + 8 })), COL.tram);
      this.count.alighted++;
    }
  }
  /** Waiting people drawn on the platform. */
  drawPlatform(m: BaseMap) {
    const S = this.stationOf();
    if (!S || !S.L.station.seg) return;
    const seg = this.B.byId.get(S.L.station.seg)!, ss = this.stripsOf(seg), offs = stripOffsets(ss), i = ss.findIndex((x) => x.kind === 'platform');
    if (i < 0) return;
    const r = Math.max(1.2 * m.dpr, 0.36 * m.scale);
    for (let k = 0; k < Math.min(60, this.waiting); k++) {
      const s = S.L.station.s! + ((k * 7.3) % S.L.station.len) * 0.95 + 1, q = at(seg.poly, Math.min(seg.len - 1, s)), o = offs[i] + (((k * 0.37) % 1) - 0.5) * 1.6;
      person(m.ctx, m.X(q.x - q.dy * o), m.Y(q.y + q.dx * o), r, COL.tram);
    }
  }

  private bikeLine(st: string, back: boolean): Poly {
    const pts: Pt[] = [];
    // a continuous run of the street's segments (a street can branch, e.g. around a garden)
    const segs: Seg[] = [];
    for (const s of this.B.bySt[st]) if (!segs.length || segs[segs.length - 1].b === s.a) segs.push(s);
    for (const seg of segs) {
      const ss = this.stripsOf(seg), offs = stripOffsets(ss);
      let i = ss.findIndex((s) => s.kind === 'bike');
      let off = i >= 0 ? offs[i] + (back ? 0.6 : -0.6) : 0;
      if (i < 0) { i = back ? ss.findIndex((s) => s.kind === 'lane' || s.kind === 'bus') : ss.length - 1 - [...ss].reverse().findIndex((s) => s.kind === 'lane' || s.kind === 'bus'); off = i >= 0 && i < ss.length ? offs[i] + (back ? 1 : -1) : 0; }
      pts.push(...offset(seg.poly.pts, off));
    }
    return mkPoly(back ? reverse(pts) : pts);
  }

  /** A red or green bar at every signalised stop line that vehicles use. */
  drawSignals(m: BaseMap) {
    const c = m.ctx, t = this.traffic.t;
    for (const l of this.legs.values()) {
      if (!l.red) continue;
      const q = at(l.poly, l.poly.len), z = 1.5;
      c.strokeStyle = l.red(t) ? '#d93a2b' : '#2e9e5b'; c.lineWidth = Math.max(2, 0.55 * m.scale); c.lineCap = 'round';
      c.beginPath(); c.moveTo(m.X(q.x - q.dy * z), m.Y(q.y + q.dx * z)); c.lineTo(m.X(q.x + q.dy * z), m.Y(q.y - q.dx * z)); c.stroke();
    }
  }

  draw(m: BaseMap) { this.walkers.draw(m); this.riders.draw(m); this.drawPlatform(m); this.traffic.draw(m); }

  /** Pre-run so the map looks alive from the first frame. */
  warm(sec = 60) { for (let t = 0; t < sec; t += 0.25) this.step(0.25); }
}
export type { Veh };
