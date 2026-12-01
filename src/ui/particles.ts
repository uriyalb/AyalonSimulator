// Illustrative agents, for the picture only (the numbers come from the deterministic model).
// Vehicles drive whole routes made of lane legs (stopping before each junction) joined by curved
// connector legs through the junction. Car-following is the Intelligent Driver Model, so vehicles
// accelerate and brake smoothly behind each other, at red lights and at bus stops.
import { mkPoly, at, offset, reverse, roundCorners, type Poly, type Pt } from '../engine/geom';
import type { BaseMap } from './basemap';
import { vehicle, person, bike, tram, COL } from './draw';

export const rand = () => Math.random();
export const poissonDue = (ratePerSec: number, dt: number) => rand() < 1 - Math.exp(-ratePerSec * dt);

// ---------------- vehicles on routes ----------------
export interface Leg {
  poly: Poly;
  /** red at time t (seconds) for a leg that ends at a signal's stop line */
  red?: (t: number) => boolean;
  /** a junction connector (no stopping inside it) */
  conn?: boolean;
  /** underground: vehicles on it are not drawn */
  under?: boolean;
  /** fade a vehicle in over the first / out over the last metres of this leg (garage ramps) */
  fadeIn?: number; fadeOut?: number;
  /** speed limit on this leg (curves through junctions) */
  vmax?: number;
}
export type VKind = 'car' | 'bus' | 'tram';
export interface Veh {
  legs: Leg[]; i: number; s: number; v: number; v0: number; len: number; w: number; col: string; kind: VKind;
  /** a stop: leg index and position along it, and seconds left to wait there */
  stopAt?: { i: number; s: number; wait: number; done?: boolean; onArrive?: () => void; onLeave?: () => void };
  age: number; travelled: number; total: number; hd?: number; gone?: boolean;
  /** extra state for users of the class (e.g. a parking search) */
  tag?: unknown; halo?: string; ignoreRed?: boolean;
  onEnd?: (v: Veh) => void;
}

const IDM = { A: 1.4, B: 2.2, T: 1.3, s0: 2.2 };

export class Traffic {
  t = 0;
  vehs: Veh[] = [];
  private on = new Map<Leg, Veh[]>();
  add(legs: Leg[], kind: VKind, v0: number, opts: Partial<Veh> = {}): Veh | null {
    if (!legs.length) return null;
    const first = this.on.get(legs[0]) ?? [];
    const len = opts.len ?? (kind === 'bus' ? 12 : kind === 'tram' ? 45 : 4.5);
    if (first.length && first[first.length - 1].s < len + 4) return null;
    const v: Veh = {
      legs, i: 0, s: 0, v: v0 * 0.8, v0: v0 * (0.88 + 0.24 * rand()), len, kind,
      col: kind === 'bus' ? COL.bus : kind === 'tram' ? COL.tram : COL.car[Math.floor(rand() * COL.car.length)],
      w: kind === 'bus' ? 2.5 : kind === 'tram' ? 2.65 : 1.85, age: 0, travelled: 0, total: legs.reduce((a, l) => a + l.poly.len, 0), ...opts,
    };
    this.vehs.push(v);
    this.list(legs[0]).push(v);
    return v;
  }
  private list(l: Leg) { let x = this.on.get(l); if (!x) { x = []; this.on.set(l, x); } return x; }

  /** What v must stop behind, looking ahead along its route.
   * gap: distance for the car-following rule; hard: how far it may move at most.
   * A vehicle ahead is kept at the standstill distance; a stop point or a stop line is driven up to
   * exactly, so for those the rule sees the distance plus the standstill gap. */
  private gapAhead(v: Veh, k: number, arr: Veh[]): { gap: number; hard: number; dv: number } {
    const leg = v.legs[v.i];
    let gap = Infinity, hard = Infinity, dv = 0;
    const point = (g: number) => { const e = Math.max(0, g) + IDM.s0; if (e < gap) { gap = e; hard = Math.max(0, g); dv = v.v; } };
    if (k > 0) { const l = arr[k - 1]; gap = l.s - l.len - v.s; hard = gap - 0.3; dv = v.v - l.v; }
    // a stop (bus stop, tram platform, a parking bay) on this leg
    const st = v.stopAt;
    if (st && !st.done && st.i === v.i && st.s >= v.s - 1.5) point(st.s - v.s);
    // red light at the end of this leg
    if (leg.red && !v.ignoreRed && v.i < v.legs.length - 1 && leg.red(this.t)) {
      const g = leg.poly.len - 0.8 - v.s;
      // too close to stop comfortably: go through on amber
      if (g > -0.5 && !(g < (v.v * v.v) / (2 * IDM.B * 1.6) && v.v > 3)) point(g);
    }
    // the last vehicle on the next legs of the route
    if (k === 0) {
      let d = leg.poly.len - v.s;
      for (let j = v.i + 1; j < v.legs.length && d < 80; j++) {
        const nx = this.on.get(v.legs[j]);
        if (nx && nx.length) { const t = nx[nx.length - 1]; const g = d + t.s - t.len; if (g < gap) { gap = g; hard = g - 0.3; dv = v.v - t.v; } break; }
        d += v.legs[j].poly.len;
      }
    }
    return { gap, hard, dv };
  }

  step(dt: number) {
    this.t += dt;
    for (const [, arr] of this.on) {
      for (let k = 0; k < arr.length; k++) {
        const v = arr[k];
        v.age += dt;
        const st = v.stopAt;
        if (st && !st.done && st.i === v.i && Math.abs(st.s - v.s) < 1.5 && v.v < 0.8) {
          if (st.onArrive) { st.onArrive(); st.onArrive = undefined; }
          v.v = 0; st.wait -= dt;
          if (st.wait <= 0) { st.done = true; st.onLeave?.(); }
          continue;
        }
        const { gap, hard, dv } = this.gapAhead(v, k, arr);
        const sStar = IDM.s0 + Math.max(0, v.v * IDM.T + (v.v * dv) / (2 * Math.sqrt(IDM.A * IDM.B)));
        // slow for a curve on this leg, or the next one when it is close
        const leg = v.legs[v.i], nx = v.legs[v.i + 1];
        let v0 = Math.min(v.v0, leg.vmax ?? Infinity);
        if (nx?.vmax && leg.poly.len - v.s < 18) v0 = Math.min(v0, nx.vmax + (leg.poly.len - v.s) * 0.35);
        const free = 1 - Math.pow(v.v / v0, 4);
        let a = IDM.A * (free - (gap < 200 ? (sStar / Math.max(0.1, gap)) ** 2 : 0));
        a = Math.max(-8, Math.min(IDM.A, a));
        v.v = Math.max(0, v.v + a * dt);
        let ds = v.v * dt;
        if (hard !== Infinity) ds = Math.min(ds, Math.max(0, hard));
        v.s += ds; v.travelled += ds;
        // heading eases toward the path's direction at a rate that does not depend on the frame rate
        const q = at(v.legs[v.i].poly, Math.min(v.s, v.legs[v.i].poly.len)), want = Math.atan2(-q.dy, q.dx);
        if (v.hd === undefined) v.hd = want;
        let d = want - v.hd; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
        // and no faster than a car can turn (radius about 3 m at its speed)
        const maxTurn = (v.v / 3 + 0.4) * dt;
        v.hd += Math.max(-maxTurn, Math.min(maxTurn, d * (1 - Math.exp(-14 * dt))));
      }
    }
    // hand over to the next leg / leave
    for (const v of this.vehs) {
      let leg = v.legs[v.i];
      while (v.s >= leg.poly.len) {
        const arr = this.on.get(leg)!;
        arr.splice(arr.indexOf(v), 1);
        if (v.i === v.legs.length - 1) { v.gone = true; v.onEnd?.(v); break; }
        v.s -= leg.poly.len; v.i++;
        leg = v.legs[v.i];
        this.list(leg).push(v);
      }
    }
    if (this.vehs.some((v) => v.gone)) this.vehs = this.vehs.filter((v) => !v.gone);
  }
  /** Position, heading (canvas radians) and fade of a vehicle at distance back from its front. */
  pose(v: Veh, m: BaseMap, back = 0): { x: number; y: number; ang: number } {
    let i = v.i, s = v.s - back;
    while (s < 0 && i > 0) { i--; s += v.legs[i].poly.len; }
    const q = at(v.legs[i].poly, s);
    return { x: m.X(q.x), y: m.Y(q.y), ang: Math.atan2(-q.dy, q.dx) };
  }
  alpha(v: Veh) {
    const leg = v.legs[v.i];
    if (leg.under) return 0;
    let a = Math.min(1, v.age / 0.8, Math.max(0, (v.total - v.travelled) / 8));
    if (leg.fadeOut) a = Math.min(a, Math.max(0, (leg.poly.len - v.s) / leg.fadeOut));
    if (leg.fadeIn) a = Math.min(a, Math.max(0, v.s / leg.fadeIn));
    // into / out of a tunnel link
    const nx = v.legs[v.i + 1], pv = v.legs[v.i - 1];
    if (nx?.under && !leg.fadeOut) a = Math.min(a, Math.max(0, (leg.poly.len - v.s) / 10));
    if (pv?.under && !leg.fadeIn) a = Math.min(a, Math.max(0, v.s / 10));
    return a;
  }
  draw(m: BaseMap) {
    const k = m.scale, c = m.ctx;
    for (const v of this.vehs) {
      const a = this.alpha(v);
      if (a <= 0.01) continue;
      { const q = at(v.legs[v.i].poly, v.s); if (!m.inFrame(q.x, q.y, 12)) continue; } // queues beyond the map's frame
      if (v.kind === 'tram') {
        const sec = v.len / 2;
        tram(c, [this.pose(v, m, 0), this.pose(v, m, sec + 0.6)], sec - 0.6, v.w, k, v.col, a);
        continue;
      }
      const p = this.pose(v, m);
      vehicle(c, p.x, p.y, v.hd ?? p.ang, v.len, v.w, k, v.col, v.kind, a, v.halo);
    }
  }
  remove(v: Veh) {
    const arr = this.on.get(v.legs[v.i]);
    if (arr) { const k = arr.indexOf(v); if (k >= 0) arr.splice(k, 1); }
    v.gone = true;
    this.vehs = this.vehs.filter((x) => x !== v);
  }
  /** Vehicles stopped or crawling (for the live counters). */
  queued() { return this.vehs.filter((v) => v.v < 1 && v.age > 1).length; }
  clear() { this.vehs = []; this.on.clear(); }
}

// ---------------- walkers ----------------
interface Walker { poly: Poly; s: number; v: number; stops: { s: number; wait: number }[]; col: string; age: number; onEnd?: () => void }
export class Walkers {
  ws: Walker[] = [];
  /** A walk along pts: corners rounded, and a sideways place on the sidewalk (lat, metres) kept through the turns. */
  add(pts: Pt[], stops: { s: number; wait: number }[], col = COL.ped, onEnd?: () => void, lat = (rand() - 0.5) * 1.4) {
    const clean = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.05);
    if (clean.length < 2) return;
    const poly = mkPoly(roundCorners(offset(roundCorners(clean, 1.2), lat), 1.2));
    if (poly.len < 3) return;
    this.ws.push({ poly, s: 0, v: 1.05 + rand() * 0.5, stops: stops.map((x) => ({ ...x })), col, age: 0, onEnd });
  }
  step(dt: number) {
    for (const w of this.ws) {
      w.age += dt;
      const st = w.stops[0];
      if (st && w.s >= st.s) { st.wait -= dt; if (st.wait > 0) continue; w.stops.shift(); }
      w.s += w.v * dt;
      if (w.s >= w.poly.len) w.onEnd?.();
    }
    this.ws = this.ws.filter((w) => w.s < w.poly.len);
  }
  draw(m: BaseMap) {
    const r = Math.max(1.3 * m.dpr, 0.4 * m.scale);
    for (const w of this.ws) {
      const q = at(w.poly, w.s), a = Math.min(1, w.age / 0.6, (w.poly.len - w.s) / 3);
      if (!m.inFrame(q.x, q.y, 12)) continue;
      person(m.ctx, m.X(q.x), m.Y(q.y), r, w.col, a);
    }
  }
}

// ---------------- cyclists along streets ----------------
interface Rider { poly: Poly; s: number; v: number; age: number }
export class Riders {
  rs: Rider[] = [];
  add(poly: Poly) { this.rs.push({ poly, s: 0, v: 3.8 + rand() * 2.4, age: 0 }); }
  step(dt: number) { for (const r of this.rs) { r.s += r.v * dt; r.age += dt; } this.rs = this.rs.filter((r) => r.s < r.poly.len); }
  draw(m: BaseMap) {
    for (const r of this.rs) {
      const q = at(r.poly, r.s), a = Math.min(1, r.age / 0.6, (r.poly.len - r.s) / 4);
      bike(m.ctx, m.X(q.x), m.Y(q.y), Math.atan2(-q.dy, q.dx), m.scale, a);
    }
  }
}

/** Lane line of a segment for a direction (lateral offset from its axis). */
export function laneLine(pts: Pt[], off: number, back: boolean): Poly {
  const o = offset(pts, off);
  return mkPoly(back ? reverse(o) : o);
}
