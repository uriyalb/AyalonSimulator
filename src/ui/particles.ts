// Illustrative agents, for the picture only (the numbers come from the deterministic model).
// Cars and buses drive whole routes from the assignment (entrance -> exit), turn at junctions, stop at
// red lights and queue; pedestrians walk random trips on the walking network and wait at red crossings;
// cyclists ride along the streets. Random timing and speeds, so nothing repeats.
import { mkPoly, at, offset, reverse, type Poly, type Pt } from '../engine/geom';
import type { BaseMap } from './basemap';

export const rand = () => Math.random();
export const poissonDue = (ratePerSec: number, dt: number) => rand() < 1 - Math.exp(-ratePerSec * dt);

// ---------------- vehicles on routes ----------------
export interface Leg { poly: Poly; red?: (t: number) => boolean }
interface Veh { legs: Leg[]; i: number; s: number; v: number; v0: number; len: number; col: string; w: number; dwellAt?: number; dwell?: number }

export class Traffic {
  t = 0;
  vehs: Veh[] = [];
  private on = new Map<Leg, Veh[]>();
  add(legs: Leg[], kind: 'car' | 'bus', v0: number, dwellAt?: number): boolean {
    if (!legs.length) return false;
    const first = this.on.get(legs[0]) ?? [];
    const len = kind === 'bus' ? 12 : 4.5;
    if (first.length && first[first.length - 1].s < len + 4) return false;
    const v: Veh = { legs, i: 0, s: 0, v: v0 * 0.7, v0: v0 * (0.85 + 0.3 * rand()), len, col: kind === 'bus' ? '#d93a2b' : CAR_COLS[Math.floor(rand() * CAR_COLS.length)], w: kind === 'bus' ? 2.5 : 1.9, dwellAt, dwell: kind === 'bus' ? 10 + rand() * 15 : 0 };
    this.vehs.push(v);
    this.list(legs[0]).push(v);
    return true;
  }
  private list(l: Leg) { let x = this.on.get(l); if (!x) { x = []; this.on.set(l, x); } return x; }
  step(dt: number) {
    this.t += dt;
    for (const arr of this.on.values()) arr.sort((a, b) => b.s - a.s);
    for (const [leg, arr] of this.on) {
      const red = leg.red?.(this.t) ?? false;
      for (let k = 0; k < arr.length; k++) {
        const v = arr[k];
        let lim = Infinity;
        if (k > 0) lim = arr[k - 1].s - arr[k - 1].len - 2.5;
        const last = v.i === v.legs.length - 1;
        if (!last) {
          if (red && v.s < leg.poly.len - 1) lim = Math.min(lim, leg.poly.len - 2);
          const nx = this.on.get(v.legs[v.i + 1]);
          const tail = nx && nx.length ? nx[nx.length - 1] : null;
          if (tail && tail.s < tail.len + 3) lim = Math.min(lim, leg.poly.len - 0.5);
        }
        if (v.dwellAt !== undefined && v.i === v.dwellAt && v.dwell! > 0 && v.s >= leg.poly.len * 0.45) { v.dwell! -= dt; v.v = 0; continue; }
        const gap = lim - v.s;
        const want = gap < 25 ? Math.min(v.v0, Math.max(0, gap / 1.6)) : v.v0;
        v.v = want > v.v ? Math.min(want, v.v + 2.2 * dt) : want;
        v.s = Math.min(v.s + v.v * dt, Math.max(v.s, lim));
      }
    }
    // hand over to the next leg / leave
    for (const v of this.vehs) {
      const leg = v.legs[v.i];
      if (v.s < leg.poly.len) continue;
      const arr = this.on.get(leg)!;
      arr.splice(arr.indexOf(v), 1);
      if (v.i === v.legs.length - 1) { (v as Veh & { gone?: boolean }).gone = true; continue; }
      v.s -= leg.poly.len; v.i++;
      this.list(v.legs[v.i]).push(v);
    }
    this.vehs = this.vehs.filter((v) => !(v as Veh & { gone?: boolean }).gone);
  }
  draw(m: BaseMap) {
    for (const v of this.vehs) { const q = at(v.legs[v.i].poly, v.s); m.rect(q.x, q.y, q.dx, q.dy, v.len, v.w, v.col); }
  }
  clear() { this.vehs = []; this.on.clear(); }
}
const CAR_COLS = ['#2b2f36', '#2b2f36', '#3d4450', '#5b6270', '#25324a', '#4a3f3a'];

// ---------------- walkers ----------------
interface Walker { poly: Poly; s: number; v: number; lat: number; stops: { s: number; wait: number }[]; col: string }
export class Walkers {
  ws: Walker[] = [];
  add(pts: Pt[], stops: { s: number; wait: number }[], col = '#3559c7') {
    if (pts.length < 2) return;
    const poly = mkPoly(pts);
    if (poly.len < 3) return;
    this.ws.push({ poly, s: 0, v: 1.1 + rand() * 0.45, lat: (rand() - 0.5) * 1.4, stops: stops.map((x) => ({ ...x })), col });
  }
  step(dt: number) {
    for (const w of this.ws) {
      const st = w.stops[0];
      if (st && w.s >= st.s) { st.wait -= dt; if (st.wait > 0) continue; w.stops.shift(); }
      w.s += w.v * dt;
    }
    this.ws = this.ws.filter((w) => w.s < w.poly.len);
  }
  draw(m: BaseMap) {
    const r = Math.max(1.4 * m.dpr, 0.42 * m.scale);
    for (const w of this.ws) { const q = at(w.poly, w.s); m.dot(q.x - q.dy * w.lat, q.y + q.dx * w.lat, r, w.col); }
  }
}

// ---------------- cyclists along streets ----------------
interface Rider { poly: Poly; s: number; v: number }
export class Riders {
  rs: Rider[] = [];
  add(poly: Poly) { this.rs.push({ poly, s: 0, v: 3.8 + rand() * 2.4 }); }
  step(dt: number) { for (const r of this.rs) r.s += r.v * dt; this.rs = this.rs.filter((r) => r.s < r.poly.len); }
  draw(m: BaseMap) { for (const r of this.rs) { const q = at(r.poly, r.s); m.rect(q.x, q.y, q.dx, q.dy, 1.8, 0.7, '#1f8a4c'); } }
}

/** Lane line of a segment for a direction (lateral offset from its axis). */
export function laneLine(pts: Pt[], off: number, back: boolean): Poly {
  const o = offset(pts, off);
  return mkPoly(back ? reverse(o) : o);
}
