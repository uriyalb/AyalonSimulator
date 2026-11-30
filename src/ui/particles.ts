// Illustrative agents: each stream emits agents at its computed rate and moves them at its computed
// speed; vehicles stop at a red light and queue behind each other. Nothing here feeds the numbers.
import { at, type Poly } from '../engine/geom';
import type { BaseMap } from './basemap';

export interface Stream {
  poly: Poly; perHour: number; speed: number; kind: 'car' | 'bus' | 'bike' | 'ped';
  red?: (t: number) => boolean; gap?: number; phase?: number;
}
interface Agent { s: number }
const LOOK: Record<Stream['kind'], { len: number; w: number; col: string; gap: number }> = {
  car: { len: 4.5, w: 1.9, col: '#2b2f36', gap: 2 },
  bus: { len: 12, w: 2.5, col: '#d93a2b', gap: 2.5 },
  bike: { len: 1.8, w: 0.7, col: '#1f8a4c', gap: 1 },
  ped: { len: 0, w: 0, col: '#3559c7', gap: 0.4 },
};

export class Agents {
  streams: { st: Stream; ag: Agent[]; acc: number }[] = [];
  t = 0;
  set(streams: Stream[]) {
    this.streams = streams.map((st, i) => {
      // pre-fill so the picture is complete at rest
      const ag: Agent[] = [];
      const h = st.perHour > 0 ? 3600 / st.perHour : Infinity;
      const spacing = h * st.speed;
      if (isFinite(spacing) && spacing > 0) for (let s = ((i * 7.3) % spacing); s < st.poly.len; s += spacing) ag.unshift({ s });
      return { st, ag: ag.sort((a, b) => b.s - a.s), acc: 0 };
    });
  }
  step(dt: number) {
    this.t += dt;
    for (const x of this.streams) {
      const { st, ag } = x, L = LOOK[st.kind];
      if (st.perHour > 0) {
        x.acc += dt;
        const h = 3600 / st.perHour;
        if (x.acc >= h) {
          x.acc -= h;
          const last = ag[ag.length - 1];
          if (!last || last.s > L.len + L.gap + 1) ag.push({ s: 0 });
        }
      }
      const red = st.red?.(this.t) ?? false;
      for (let i = 0; i < ag.length; i++) {
        const a = ag[i];
        let lim = Infinity;
        if (i > 0) lim = ag[i - 1].s - LOOK[st.kind].len - L.gap;
        if (red && a.s < st.poly.len - 2) lim = Math.min(lim, st.poly.len - 2.5);
        a.s = Math.min(a.s + st.speed * dt, Math.max(a.s, lim));
      }
      while (ag.length && ag[0].s >= st.poly.len) ag.shift();
    }
  }
  draw(m: BaseMap, pedR = 1.3) {
    for (const { st, ag } of this.streams) {
      const L = LOOK[st.kind];
      for (const a of ag) {
        const q = at(st.poly, a.s);
        if (st.kind === 'ped') m.dot(q.x, q.y, Math.max(pedR * m.dpr, 0.45 * m.scale), L.col);
        else m.rect(q.x, q.y, q.dx, q.dy, L.len, L.w, L.col);
      }
    }
  }
}
