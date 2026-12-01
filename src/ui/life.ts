// Street life for the map: cars on the assignment's routes, buses on their lines, trams on the light rail,
// cyclists along streets and pedestrians on walking trips. Purely illustrative.
import { mkPoly, offset, reverse, cut, at, hermite, roundCorners, distToPoly, type Pt, type Poly } from '../engine/geom';
import { lrtAlignment } from './lrt';
import type { Block, Seg, Strip, StreetSet, StreetId } from '../model/block';
import { stripOffsets, isGarage } from '../model/block';
import type { Result, Arc } from '../model/assign';
import { baseGraph, allPairs, doors, routeWalk, reanchor, snap, type Anchor, type Graph } from '../model/walk';
import { Traffic, Walkers, Riders, rand, poissonDue, type Leg, type Veh } from './particles';
import { person, COL, TOK } from './draw';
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

  /** Vehicles from before the last change: they finish their trips on the old geometry, so nothing vanishes. */
  retiring: Traffic | null = null;
  setResult(r: Result) { this.res = r; this.refresh(); }
  removeVeh(v: Veh) { this.traffic.remove(v); this.retiring?.remove(v); }
  /** Geometry changed without a new traffic result (e.g. a lane moved). */
  refresh() {
    this.legs.clear(); this.conns.clear(); this.radius.clear();
    if (this.traffic.vehs.length) {
      const old = this.traffic;
      if (this.retiring) for (const v of this.retiring.vehs) old.vehs.push(v); // rare: two changes in a row
      this.retiring = old;
    }
    const t = this.traffic.t;
    this.traffic = new Traffic(); this.traffic.t = t;
  }

  rad(node: string) {
    let r = this.radius.get(node);
    // far enough from the node that every turn is an arc a car can drive, not a pivot: past the
    // junction's carriageway, at least 4.5 m, and 2.5 m beyond the outermost lane
    if (r === undefined) {
      r = 0;
      if (this.B.nodes.has(node) && !this.B.gates.has(node)) {
        let lane = 0;
        for (const s of this.B.segs) if (s.a === node || s.b === node) {
          const ss = this.stripsOf(s), offs = stripOffsets(ss);
          ss.forEach((x, i) => { if (x.kind === 'lane' || x.kind === 'bus' || x.kind === 'ramp') lane = Math.max(lane, Math.abs(offs[i]) + x.width / 2); });
        }
        r = Math.max(4.5, junctionRadius(this.B, this.stripsOf, node), lane + 2.5);
      }
      this.radius.set(node, r);
    }
    return r;
  }

  /** The lane leg of an arc for a strip kind, trimmed to the junctions' stop lines. */
  private leg(a: Arc, kind: 'car' | 'bus' | 'tram'): LegKey | null {
    const res = this.res!;
    if (isGarage(a.seg)) {
      const key = `${a.id}:g`;
      let l = this.legs.get(key);
      if (!l) {
        const p = a.seg.poly, park = a.to === 'GARP' || a.from === 'GARP';
        // down a ramp the car fades into the dark; up a ramp it appears; the parking itself is out of sight
        l = { poly: mkPoly(cut(p, this.rad(a.from), p.len - this.rad(a.to))), under: park, fadeOut: a.to === 'GAR' ? 14 : undefined, fadeIn: a.from === 'GAR' ? 14 : undefined };
        this.legs.set(key, l);
      }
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
      const o = roundCorners(offset(a.seg.poly.pts, offs[i]), 8);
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
          const pts = gap < 0.5 ? [[a0.x, a0.y], [a1.x, a1.y]] as Pt[] : hermite(a0, a1);
          // a link out of the underground node is the tunnel: not drawn
          // comfortable speed through the curve: lateral acceleration about 2 m/s²
          let turn = Math.abs(Math.atan2(a0.dx * a1.dy - a0.dy * a1.dx, a0.dx * a1.dx + a0.dy * a1.dy));
          const poly = mkPoly(pts), R = turn > 0.05 ? poly.len / turn : Infinity;
          c = { poly, conn: true, under: arcs[j - 1].to === 'GAR', vmax: Math.max(3, Math.sqrt(2 * R)) };
          void (turn = 0);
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
    if (this.retiring) { this.retiring.step(dt); if (!this.retiring.vehs.length) this.retiring = null; }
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
      const leg = this.tramLeg(L, dir);
      if (!leg || !L.station.p) continue;
      // the front stops at the far end of the platform in the direction of travel
      const sp = distToPoly(leg.poly, L.station.p[0], L.station.p[1]).s;
      const s = Math.max(5, Math.min(leg.poly.len - 1, dir === 'fwd' ? sp + L.station.len : sp));
      const off = Math.round((f.off / 2 / f.perHour) * 0.5);
      this.traffic.add([leg], 'tram', 11, {
        len: L.vehLen, col: L.color, ignoreRed: true,
        stopAt: { i: 0, s, wait: L.dwell, onArrive: () => { this.alight(S, off); this.count.trams++; }, onLeave: () => { this.waiting = Math.max(0, this.waiting - Math.round((f.on / 2 / f.perHour) * 0.5)); } },
      });
    }
  }
  /** One continuous leg along the track (see lrt.ts), cached until the geometry changes. */
  private tramLeg(L: NonNullable<Block['cfg']['streets'][string]['lrt']>, dir: 'fwd' | 'back'): Leg | null {
    const key = `lrt:${dir}`;
    let l = this.legs.get(key);
    if (!l) { const p = lrtAlignment(this.B, this.stripsOf, L, dir); if (!p) return null; l = { poly: p }; this.legs.set(key, l); }
    return l;
  }
  private platformExit(S: NonNullable<ReturnType<Life['stationOf']>>): Anchor | null {
    const p = S.L.station.p;
    return p ? snap(this.G, p, ['sidewalk']) : null;
  }
  /** People getting off: along the platform to its end at the junction, then on the sidewalks. */
  private alight(S: NonNullable<ReturnType<Life['stationOf']>>, n: number) {
    const from = this.platformExit(S), L = S.L;
    if (!from || !L.station.seg) return;
    const seg = this.B.byId.get(L.station.seg)!, ss = this.stripsOf(seg), offs = stripOffsets(ss), pi = ss.findIndex((x) => x.kind === 'platform');
    if (pi < 0) return;
    const onPlat = (s: number, lat = 0): Pt => { const q = at(seg.poly, Math.max(0, Math.min(seg.len, s))), o = offs[pi] + lat; return [q.x - q.dy * o, q.y + q.dx * o]; };
    const s0 = L.station.s!, end = onPlat(s0 + 1);
    for (let i = 0; i < n; i++) {
      const b = this.randomAnchor(), r = routeWalk(this.G, this.D, from, b, rand);
      const start = onPlat(s0 + 3 + rand() * (L.station.len - 6), (rand() - 0.5) * 1.6);
      const lead = Math.hypot(end[0] - start[0], end[1] - start[1]) + Math.hypot(r.pts[0][0] - end[0], r.pts[0][1] - end[1]);
      this.walkers.add([start, end, ...r.pts], r.stops.map((x) => ({ ...x, s: x.s + lead })), COL.tram, undefined, 0);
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
    const sm = roundCorners(pts, 4);
    return mkPoly(back ? reverse(sm) : sm);
  }

  /** A red or green bar at every signalised stop line that vehicles use. */
  drawSignals(m: BaseMap) {
    const c = m.ctx, t = this.traffic.t;
    for (const l of this.legs.values()) {
      if (!l.red) continue;
      const q = at(l.poly, l.poly.len), z = 1.5;
      c.strokeStyle = l.red(t) ? TOK.bad : TOK.good; c.lineWidth = Math.max(2, 0.55 * m.scale); c.lineCap = 'round';
      c.beginPath(); c.moveTo(m.X(q.x - q.dy * z), m.Y(q.y + q.dx * z)); c.lineTo(m.X(q.x + q.dy * z), m.Y(q.y - q.dx * z)); c.stroke();
    }
  }

  draw(m: BaseMap) { this.walkers.draw(m); this.riders.draw(m); this.drawPlatform(m); this.retiring?.draw(m); this.traffic.draw(m); }

  /** Pre-run so the map looks alive from the first frame. */
  warm(sec = 60) { for (let t = 0; t < sec; t += 0.25) this.step(0.25); }
}
export type { Veh };
