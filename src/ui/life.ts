// Street life for the map: spawns cars on assignment routes, buses on their lines, cyclists along
// streets and pedestrians on random walking trips. Purely illustrative.
import { mkPoly, offset, reverse, type Pt } from '../engine/geom';
import type { Block, Seg, Strip } from '../model/block';
import { stripOffsets } from '../model/block';
import type { Result, Arc } from '../model/assign';
import { baseGraph, allPairs, doors, routeWalk, reanchor, type Anchor, type Graph } from '../model/walk';
import { Traffic, Walkers, Riders, rand, poissonDue, type Leg } from './particles';
import type { BaseMap } from './basemap';

export class Life {
  traffic = new Traffic(); walkers = new Walkers(); riders = new Riders();
  private legs = new Map<string, Leg>();
  private res: Result | null = null;
  private G: Graph; private D: Float64Array; private anchors: Anchor[] = [];
  pedRate = 0.9; // walking trips started per second (illustration density)
  carScale = 1;

  constructor(private B: Block, private stripsOf: (seg: Seg) => Strip[]) {
    this.G = baseGraph(B);
    this.D = allPairs(this.G);
    this.setWalkAnchors();
  }
  /** Use another walking network (question 3 adds passages). */
  setWalkGraph(G: Graph, D: Float64Array, extra: Anchor[] = []) { this.G = G; this.D = D; this.setWalkAnchors(extra); }
  private setWalkAnchors(extra: Anchor[] = []) {
    const B = this.B, G = this.G;
    const homes = doors(B, G).map((d) => reanchor(G, d.p));
    const stops = B.raw.busStops.map((s) => reanchor(G, s.p));
    const ends = G.nodes.filter((n) => n.gate).map((n) => reanchor(G, n.p));
    this.anchors = [...homes, ...homes, ...stops, ...stops, ...ends, ...ends, ...ends, ...extra, ...extra];
  }

  setResult(r: Result) { this.res = r; this.legs.clear(); this.traffic.clear(); }

  private leg(a: Arc, kind: 'car' | 'bus'): Leg | null {
    const res = this.res!;
    const ss = this.stripsOf(a.seg), offs = stripOffsets(ss);
    let i = kind === 'bus' ? ss.findIndex((s) => s.kind === 'bus' && s.dir === a.dir) : -1;
    if (i < 0) {
      const lanes = ss.map((s, k) => ({ s, k })).filter(({ s }) => s.kind === 'lane' && (s.dir === a.dir || s.dir === 'both'));
      if (!lanes.length) return null;
      i = lanes[Math.floor(rand() * lanes.length)].k;
    }
    const key = `${a.id}:${i}`;
    let l = this.legs.get(key);
    if (!l) {
      const o = offset(a.seg.poly.pts, offs[i]);
      const ap = res.appr.get(a), C = this.B.cfg.assumptions.cycle;
      l = { poly: mkPoly(a.dir === 'back' ? reverse(o) : o), red: ap?.signal ? (t: number) => { const tau = t % C; return !(tau >= ap.start! && tau < ap.start! + ap.g); } : undefined };
      this.legs.set(key, l);
    }
    return l;
  }

  step(dt: number) {
    const res = this.res;
    if (res) {
      // cars on routes, in proportion to the assigned demand
      for (const r of res.routes) if (poissonDue((r.v / 3600) * this.carScale, dt)) {
        const legs = r.arcs.map((a) => this.leg(a, 'car')).filter(Boolean) as Leg[];
        this.traffic.add(legs, 'car', 8 + rand() * 3);
      }
      // buses
      for (const line of this.B.cfg.busLines) {
        const b = res.buses.find((x) => x.name === line.name);
        if (!b?.ok || !poissonDue(line.perHour / 3600, dt)) continue;
        const arcs: Arc[] = [];
        for (let i = 1; i < line.path.length; i++) { const a = res.net.arcs.find((x) => x.from === line.path[i - 1] && x.to === line.path[i]); if (a) arcs.push(a); }
        const legs = arcs.map((a) => this.leg(a, 'bus')).filter(Boolean) as Leg[];
        const stopAt = arcs.findIndex((a) => a.seg.street !== 'arm');
        this.traffic.add(legs, 'bus', 7, stopAt >= 0 ? stopAt : undefined);
      }
      // cyclists along each street, both directions
      for (const st of this.B.streets) {
        const f = res.streets[st];
        for (const back of [false, true]) if (poissonDue(f.bikes / 2 / 3600, dt)) this.riders.add(this.bikeLine(st, back));
      }
    }
    // walkers
    if (poissonDue(this.pedRate, dt) && this.anchors.length > 1) {
      const a = this.anchors[Math.floor(rand() * this.anchors.length)];
      let b = this.anchors[Math.floor(rand() * this.anchors.length)];
      if (Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1]) < 40) b = this.anchors[Math.floor(rand() * this.anchors.length)];
      const r = routeWalk(this.G, this.D, a, b, rand);
      this.walkers.add(r.pts, r.stops);
    }
    this.traffic.step(dt); this.walkers.step(dt); this.riders.step(dt);
  }

  private bikeLine(st: string, back: boolean) {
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

  draw(m: BaseMap) { this.walkers.draw(m); this.riders.draw(m); this.traffic.draw(m); }

  /** Pre-run so the map looks alive from the first frame. */
  warm(sec = 60) { for (let t = 0; t < sec; t += 0.25) this.step(0.25); }
}
