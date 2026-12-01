// Live parking on the map (illustration): painted bays, cars that arrive and look for a free bay along
// their search tour, park, stay a while and leave, and drivers who give up. Counters for the live panel.
import { mkPoly, offset, at, type Pt } from '../engine/geom';
import type { Block, Seg } from '../model/block';
import { kerbOffset, pointOfSeg, type Mode, type ParkingResult, type PointId, type Side } from '../model/parking';
import type { Life } from './life';
import type { Leg, Veh } from './particles';
import { rand } from './particles';
import { bay, COL } from './draw';
import type { BaseMap } from './basemap';

interface Bay { p: Pt; ang: number; dx: number; dy: number; occ: boolean; held: boolean; pulse: number; pcol: string; seg: Seg }
interface Tour { legs: Leg[]; ev: { i: number; s: number; b: number }[] }
interface Search { ev: Tour['ev']; k: number; gave: boolean }

export const SPOT_LEN = 5.5, BAY_W = 2.1;
/** Mean time a car stays parked in the illustration (shorter than reality, so the map keeps moving). */
const DWELL = 15 * 60;
const PATIENCE = 8 * 60;

export class ParkLife {
  bays: Bay[] = [];
  private tours: Tour[] = [];
  private acc = 0;
  stats = { gaveUp: 0, parkedTotal: 0 };
  garage = { occ: 0, cap: 0 };
  occ = 0.95;

  constructor(private B: Block, private life: Life) {}

  rebuild(res: ParkingResult, modes: Record<PointId, Mode>, occ: number) {
    this.occ = occ;
    const B = this.B, life = this.life;
    const old = new Map(this.bays.map((b) => [`${b.p[0].toFixed(1)},${b.p[1].toFixed(1)}`, b.occ]));
    this.bays = []; this.tours = [];
    const idx = new Map<string, number>();
    for (const [seg, list] of res.spaces) {
      const id = pointOfSeg(B, seg)!;
      for (const sp of list) {
        const line = mkPoly(offset(seg.poly.pts, kerbOffset(B, seg, modes[id], sp.side)));
        const q = at(line, sp.s), key = `${q.x.toFixed(1)},${q.y.toFixed(1)}`;
        idx.set(`${seg.id}:${sp.side}:${sp.s.toFixed(1)}`, this.bays.length);
        this.bays.push({ p: [q.x, q.y], ang: 0, dx: q.dx, dy: q.dy, occ: old.get(key) ?? rand() < occ, held: false, pulse: 0, pcol: COL.free, seg });
      }
    }
    for (const t of res.tours.slice(0, 60)) {
      const legs = life.route(t.arcs, 'car');
      if (!legs.length) continue;
      const ev: Tour['ev'] = [];
      t.arcs.forEach((a, j) => {
        const sp = res.spaces.get(a.seg) ?? [];
        for (const x of sp) {
          const b = idx.get(`${a.seg.id}:${x.side as Side}:${x.s.toFixed(1)}`);
          if (b === undefined) continue;
          const s = (a.dir === 'fwd' ? x.s : a.seg.len - x.s) - life.rad(a.from) + SPOT_LEN / 2;
          if (s > 0 && s < legs[2 * j].poly.len) ev.push({ i: 2 * j, s, b });
        }
      });
      ev.sort((x, y) => x.i - y.i || x.s - y.s);
      if (ev.length) this.tours.push({ legs, ev });
    }
  }

  step(dt: number) {
    // a parked car leaves now and then (mean stay DWELL)
    for (const b of this.bays) {
      if (b.pulse > 0) b.pulse = Math.max(0, b.pulse - dt / 1.2);
      if (b.occ && !b.held && rand() < dt / DWELL) { b.occ = false; b.pulse = 1; b.pcol = COL.free; }
    }
    // new cars looking for a space, at the rate that keeps the occupancy (spaces x occupancy / stay)
    const lam = (this.bays.length * this.occ) / DWELL;
    this.acc += dt * lam;
    while (this.acc >= 1 && this.tours.length) {
      this.acc -= 1 + (rand() - 0.5) * 0.6;
      const t = this.tours[Math.floor(rand() * this.tours.length)];
      const v = this.life.traffic.add(t.legs, 'car', 6.5, { halo: 'rgba(232,89,12,.30)', col: COL.search });
      if (v) { v.tag = { ev: t.ev, k: 0, gave: false } as Search; v.onEnd = (x) => this.onTourEnd(x); }
    }
    // searching cars: take the first free bay ahead
    for (const v of this.life.traffic.vehs) {
      const sr = v.tag as Search | undefined;
      if (!sr || sr.gave || v.stopAt) continue;
      if (v.age > PATIENCE) { sr.gave = true; v.col = COL.gaveup; v.halo = undefined; this.stats.gaveUp++; continue; }
      while (sr.k < sr.ev.length && (sr.ev[sr.k].i < v.i || (sr.ev[sr.k].i === v.i && sr.ev[sr.k].s < v.s + 2))) sr.k++;
      for (let k = sr.k; k < sr.ev.length; k++) {
        const e = sr.ev[k];
        const d = e.i === v.i ? e.s - v.s : e.i === v.i + 2 ? v.legs[v.i].poly.len - v.s + (v.legs[v.i + 1]?.poly.len ?? 0) + e.s : Infinity;
        if (d > 30) break;
        const b = this.bays[e.b];
        if (b.occ || b.held) continue;
        b.held = true;
        v.stopAt = {
          i: e.i, s: e.s, wait: 0.8,
          onLeave: () => { b.held = false; b.occ = true; b.pulse = 1; b.pcol = COL.search; this.stats.parkedTotal++; this.life.traffic.remove(v); },
        };
        break;
      }
    }
  }

  /** Drivers who reached the end of the search tour without a space count as giving up. */
  onTourEnd(v: Veh) { const sr = v.tag as Search | undefined; if (sr && !sr.gave && !v.stopAt) this.stats.gaveUp++; }

  counts() {
    let parked = 0, free = 0, searching = 0;
    for (const b of this.bays) if (b.occ) parked++; else if (!b.held) free++;
    for (const v of this.life.traffic.vehs) { const sr = v.tag as Search | undefined; if (sr && !sr.gave) searching++; }
    return { parked, free, searching, gaveUp: this.stats.gaveUp, garage: this.garage.occ };
  }

  draw(m: BaseMap) {
    const k = m.scale;
    for (const b of this.bays) {
      const ang = Math.atan2(-b.dy, b.dx);
      bay(m.ctx, m.X(b.p[0]), m.Y(b.p[1]), ang, SPOT_LEN - 0.4, BAY_W - 0.2, k, b.occ, b.pulse, b.pcol);
    }
  }
}
