// Canvas renderer: base map, cross-section strips, agents and overlays.
import { offset, reverse, at, type Pt } from '../engine/geom';
import { armState } from '../engine/network';
import type { Model, MLink, MNode, Lane } from '../engine/network';
import type { Sim, Ped } from '../engine/sim';
import type { RawNetwork, StripType } from '../engine/types';
import { congestion } from '../engine/metrics';

export type ViewMode = 'agents' | 'traffic' | 'walk' | 'people';

export const COLORS: Record<StripType | 'land' | 'bld' | 'green' | 'asphalt', string> = {
  land: '#f1ede3', bld: '#e3ded4', green: '#cfe6b8', asphalt: '#d6d9de',
  sidewalk: '#faf8f3', plaza: '#f4eddc', planting: '#bcdca0', median: '#c6e0ae',
  lane: '#d6d9de', busLane: '#f2c4bd', bikeLane: '#a9dcb8', parking: '#c9cdd3', loading: '#f1dd9b',
};
const CAR = '#2b2f36', BUS = '#d93a2b', DELIV = '#c98a00', BIKE = '#1f8a4c', PED = '#3559c7';

interface StripPoly { link: MLink; type: StripType; poly: Pt[]; }

export class MapRenderer {
  cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; raw: RawNetwork; m!: Model;
  scale = 1; ox = 0; oy = 0; dpr = 1;
  strips: StripPoly[] = [];
  base: HTMLCanvasElement | null = null;
  bounds: [number, number, number, number];

  constructor(cv: HTMLCanvasElement, raw: RawNetwork) {
    this.cv = cv; this.ctx = cv.getContext('2d')!; this.raw = raw;
    const xs = raw.netPoly.map((p) => p[0]), ys = raw.netPoly.map((p) => p[1]);
    this.bounds = [Math.min(...xs) + 15, Math.min(...ys) + 15, Math.max(...xs) - 15, Math.max(...ys) - 15];
  }

  setModel(m: Model) { this.m = m; this.prepare(); this.base = null; }

  resize() {
    const r = this.cv.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.cv.width = Math.round(r.width * this.dpr);
    this.cv.height = Math.round(r.height * this.dpr);
    const [x0, y0, x1, y1] = this.bounds;
    this.scale = Math.min(this.cv.width / (x1 - x0), this.cv.height / (y1 - y0));
    this.ox = this.cv.width / 2 - ((x0 + x1) / 2) * this.scale;
    this.oy = this.cv.height / 2 + ((y0 + y1) / 2) * this.scale;
    this.base = null;
  }
  X(x: number) { return this.ox + x * this.scale; }
  Y(y: number) { return this.oy - y * this.scale; }
  /** Screen (CSS px) to world. */
  toWorld(px: number, py: number): Pt { return [(px * this.dpr - this.ox) / this.scale, -(py * this.dpr - this.oy) / this.scale]; }

  prepare() {
    this.strips = [];
    for (const l of this.m.links) {
      const half = l.rowWidth / 2;
      let acc = 0;
      for (const s of l.strips) {
        const left = half - acc, right = half - acc - s.width;
        acc += s.width;
        const A = offset(l.poly.pts, left), B = offset(l.poly.pts, right);
        this.strips.push({ link: l, type: s.type, poly: [...A, ...reverse(B)] });
      }
    }
  }

  private path(ctx: CanvasRenderingContext2D, pts: Pt[], close = false) {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(this.X(p[0]), this.Y(p[1])) : ctx.moveTo(this.X(p[0]), this.Y(p[1]))));
    if (close) ctx.closePath();
  }

  private drawBase() {
    const c = document.createElement('canvas');
    c.width = this.cv.width; c.height = this.cv.height;
    const ctx = c.getContext('2d')!;
    const k = this.scale;
    ctx.fillStyle = COLORS.land; ctx.fillRect(0, 0, c.width, c.height);
    const flat = (f: number[]): Pt[] => { const o: Pt[] = []; for (let i = 0; i < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; };
    ctx.fillStyle = COLORS.green;
    for (const g of this.raw.background.green) { this.path(ctx, flat(g), true); ctx.fill(); }
    // background streets (outside the model)
    ctx.strokeStyle = '#ffffff'; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const s of this.raw.background.streets) { ctx.lineWidth = (s.type === 'שדרות' ? 22 : 12) * k; this.path(ctx, flat(s.pts)); ctx.stroke(); }
    ctx.fillStyle = 'rgba(60,50,30,.10)';
    for (const b of this.raw.background.buildings) { ctx.save(); ctx.translate(2 * this.dpr, 2.5 * this.dpr); this.path(ctx, flat(b), true); ctx.fill(); ctx.restore(); }
    ctx.fillStyle = COLORS.bld; ctx.strokeStyle = '#d4cec2'; ctx.lineWidth = 1;
    for (const b of this.raw.background.buildings) { this.path(ctx, flat(b), true); ctx.fill(); ctx.stroke(); }
    // model streets: sidewalk-ish first, then carriageway, then markings
    const order: StripType[][] = [['sidewalk', 'plaza', 'planting'], ['median', 'lane', 'busLane', 'bikeLane', 'parking', 'loading']];
    for (const types of order) for (const s of this.strips) if (types.includes(s.type)) { ctx.fillStyle = COLORS[s.type]; this.path(ctx, s.poly, true); ctx.fill(); }
    // junction boxes
    for (const n of this.m.nodes) {
      if (n.gate || n.arms.every((a) => a.pedOnly)) continue;
      const pts: Pt[] = [];
      for (const a of n.arms) {
        if (a.pedOnly) continue;
        const l = a.link, s = Math.max(0.5, a.setback - 0.3);
        const q = a.atA ? at(l.poly, s) : at(l.poly, l.poly.len - s);
        pts.push([q.x - q.dy * l.curb[0], q.y + q.dx * l.curb[0]], [q.x - q.dy * l.curb[1], q.y + q.dx * l.curb[1]]);
      }
      pts.push(n.p);
      const cx = n.p[0], cy = n.p[1];
      pts.sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
      ctx.fillStyle = COLORS.asphalt; this.path(ctx, pts, true); ctx.fill();
    }
    // lane edge markings
    ctx.setLineDash([2 * k, 3 * k]); ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = Math.max(1, 0.15 * k);
    for (const ln of this.m.lanes) {
      if (ln.kind === 'bike') continue;
      if (ln.idx < ln.n - 1) { const e = offset(ln.poly.pts, -ln.width / 2); this.path(ctx, e); ctx.stroke(); }
    }
    ctx.setLineDash([]);
    // centre line between opposing directions
    ctx.strokeStyle = '#f5f5f5'; ctx.lineWidth = Math.max(1, 0.25 * k);
    for (const ln of this.m.lanes) if (ln.kind !== 'bike' && ln.idx === 0 && ln.link.lanes.some((o) => o.dir !== ln.dir && o.kind !== 'bike')) { this.path(ctx, offset(ln.poly.pts, ln.width / 2)); ctx.stroke(); }
    // crosswalk zebras
    for (const e of this.m.pedEdges) {
      if (e.kind !== 'crosswalk') continue;
      const p = e.poly.pts, a = p[1], b = p[2];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]), ux = (b[0] - a[0]) / L, uy = (b[1] - a[1]) / L;
      ctx.strokeStyle = 'rgba(255,255,255,.95)'; ctx.lineWidth = 2.6 * k;
      ctx.setLineDash([0.5 * k, 0.6 * k]);
      ctx.beginPath(); ctx.moveTo(this.X(a[0] + ux * 0.4), this.Y(a[1] + uy * 0.4)); ctx.lineTo(this.X(b[0] - ux * 0.4), this.Y(b[1] - uy * 0.4)); ctx.stroke();
      ctx.setLineDash([]);
    }
    // stop lines and direction chevrons
    for (const ln of this.m.lanes) {
      const e = at(ln.poly, ln.poly.len);
      if (!ln.to.gate) {
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = Math.max(1.5, 0.35 * k);
        ctx.beginPath();
        ctx.moveTo(this.X(e.x - e.dy * ln.width * 0.45), this.Y(e.y + e.dx * ln.width * 0.45));
        ctx.lineTo(this.X(e.x + e.dy * ln.width * 0.45), this.Y(e.y - e.dx * ln.width * 0.45)); ctx.stroke();
      }
      const n = Math.max(1, Math.floor(ln.poly.len / 45));
      ctx.strokeStyle = ln.kind === 'bike' ? '#3c8f5a' : ln.kind === 'bus' ? '#b5473b' : '#8d949e';
      ctx.lineWidth = Math.max(1, 0.35 * k);
      for (let i = 0; i < n; i++) {
        const q = at(ln.poly, (ln.poly.len * (i + 0.5)) / n), z = Math.min(1.1, ln.width * 0.3);
        ctx.beginPath();
        ctx.moveTo(this.X(q.x - q.dx * z - q.dy * z), this.Y(q.y - q.dy * z + q.dx * z));
        ctx.lineTo(this.X(q.x + q.dx * z * 0.6), this.Y(q.y + q.dy * z * 0.6));
        ctx.lineTo(this.X(q.x - q.dx * z + q.dy * z), this.Y(q.y - q.dy * z - q.dx * z));
        ctx.stroke();
      }
    }
    // labels
    ctx.font = `${Math.round(12 * this.dpr)}px Heebo, Arial, sans-serif`; ctx.textAlign = 'center';
    const seen = new Set<string>();
    const byLen = [...this.m.links].sort((a, b) => b.poly.len - a.poly.len);
    for (const l of byLen) {
      if (seen.has(l.name) || l.poly.len < 40) continue;
      seen.add(l.name);
      const q = at(l.poly, l.poly.len * 0.5);
      let ang = Math.atan2(-q.dy, q.dx);
      if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
      const off = l.rowWidth / 2 + 4;
      ctx.save(); ctx.translate(this.X(q.x - q.dy * off), this.Y(q.y + q.dx * off)); ctx.rotate(ang);
      ctx.lineWidth = 3 * this.dpr; ctx.strokeStyle = COLORS.land; ctx.strokeText(l.name, 0, 0);
      ctx.fillStyle = '#5d584e'; ctx.fillText(l.name, 0, 0); ctx.restore();
    }
    // north arrow
    ctx.strokeStyle = '#7b828d'; ctx.lineWidth = 2 * this.dpr;
    const nx = 26 * this.dpr, ny = 40 * this.dpr;
    ctx.beginPath(); ctx.moveTo(nx, ny + 14 * this.dpr); ctx.lineTo(nx, ny - 12 * this.dpr); ctx.moveTo(nx - 6 * this.dpr, ny - 4 * this.dpr); ctx.lineTo(nx, ny - 12 * this.dpr); ctx.lineTo(nx + 6 * this.dpr, ny - 4 * this.dpr); ctx.stroke();
    ctx.fillStyle = '#7b828d'; ctx.fillText('צפון', nx, ny + 30 * this.dpr);
    this.base = c;
  }

  draw(sim: Sim, mode: ViewMode, sel: { kind: 'link' | 'node'; id: string } | null) {
    if (!this.base) this.drawBase();
    const ctx = this.ctx, k = this.scale;
    ctx.drawImage(this.base!, 0, 0);
    // overlays
    if (mode === 'traffic') {
      for (const d of sim.m.dlinks) {
        const c = congestion(sim, d);
        for (const ln of d.motor) { ctx.strokeStyle = heat(c); ctx.lineWidth = Math.max(2, ln.width * k * 0.8); ctx.lineCap = 'butt'; this.path(ctx, ln.poly.pts); ctx.stroke(); }
      }
    } else if (mode === 'walk') {
      const T = Math.max(1, sim.t - sim.statT0);
      for (const e of sim.m.pedEdges) {
        if (e.kind === 'crosswalk' || e.kind === 'link') continue;
        const st = sim.edge.get(e)!;
        const avg = st.pedSec / T, space = avg > 0 ? e.area / avg : 99;
        const c = space > 5.6 ? 0 : space > 3.7 ? 0.2 : space > 2.2 ? 0.45 : space > 1.4 ? 0.65 : space > 0.75 ? 0.85 : 1;
        ctx.strokeStyle = heat(c); ctx.lineWidth = Math.max(3, e.eff * k); ctx.lineCap = 'round'; this.path(ctx, e.poly.pts); ctx.stroke();
      }
    } else if (mode === 'people') {
      const h = sim.hours();
      for (const l of sim.m.links) {
        let p = 0;
        for (const d of sim.m.dlinks) if (d.link === l) { const st = sim.dl.get(d)!; p += st.persons / h; }
        for (const e of sim.m.pedEdges) if (e.link === l && (e.kind === 'sidewalk' || e.kind === 'plaza')) p += sim.edge.get(e)!.passes / h;
        if (p < 1) continue;
        ctx.strokeStyle = 'rgba(28,31,36,.55)'; ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(1.5, Math.sqrt(p) * 0.35 * k);
        this.path(ctx, l.poly.pts); ctx.stroke();
      }
    }
    // signals
    for (const n of sim.m.nodes) {
      if (!n.signal) continue;
      for (const a of n.arms) for (const ln of a.inLanes) {
        if (ln.kind === 'bike') continue;
        const st = armState(n.signal, a, sim.t);
        const e = at(ln.poly, ln.poly.len);
        ctx.fillStyle = st === 'G' ? '#22a35a' : st === 'Y' ? '#f0b400' : '#d93a2b';
        ctx.beginPath(); ctx.arc(this.X(e.x + e.dx * 0.8), this.Y(e.y + e.dy * 0.8), Math.max(2.2 * this.dpr, 0.7 * k), 0, Math.PI * 2); ctx.fill();
      }
    }
    // vehicles
    const drawVeh = (x: number, y: number, dx: number, dy: number, len: number, w: number, col: string) => {
      ctx.save(); ctx.translate(this.X(x), this.Y(y)); ctx.rotate(Math.atan2(-dy, dx));
      ctx.fillStyle = col; ctx.fillRect(-len * k, (-w / 2) * k, len * k, w * k); ctx.restore();
    };
    for (const v of sim.vehs) {
      let q, lat = 0;
      if (v.lane) { q = at(v.lane.poly, v.s); lat = v.lat; }
      else if (v.mv) q = at(v.mv.poly, v.s);
      else continue;
      const col = v.cls === 'bus' ? BUS : v.cls === 'delivery' ? DELIV : v.cls === 'bike' ? BIKE : CAR;
      const w = v.cls === 'bike' ? 0.7 : v.cls === 'bus' ? 2.5 : 1.9;
      drawVeh(q.x - q.dy * lat, q.y + q.dx * lat, q.dx, q.dy, v.len, w, col);
    }
    for (const v of sim.parked) {
      const ln = (v as unknown as { parkLane?: Lane }).parkLane;
      if (!ln) continue;
      const q = at(ln.poly, v.s), off = -(ln.width / 2 + 1.1);
      drawVeh(q.x - q.dy * off, q.y + q.dx * off, q.dx, q.dy, v.len, 2, DELIV);
    }
    // pedestrians
    const r = Math.max(1.2 * this.dpr, 0.45 * k);
    for (const p of sim.peds) {
      const st = p.path[p.pi], e = st.e;
      const q = at(e.poly, p.s);
      const lat = p.lat * Math.max(0.6, e.eff) * 0.9;
      ctx.fillStyle = p.bike ? BIKE : p.waiting ? '#e8590c' : PED;
      ctx.beginPath(); ctx.arc(this.X(q.x - q.dy * lat), this.Y(q.y + q.dx * lat), p.bike ? r * 1.3 : r, 0, Math.PI * 2); ctx.fill();
    }
    // selection
    if (sel?.kind === 'link') {
      const l = sim.m.linkById.get(sel.id);
      if (l) { ctx.strokeStyle = 'rgba(31,95,191,.85)'; ctx.lineWidth = 3 * this.dpr; for (const s of this.strips.filter((x) => x.link === l)) { this.path(ctx, s.poly, true); ctx.stroke(); } }
    } else if (sel?.kind === 'node') {
      const n = sim.m.byId.get(sel.id);
      if (n) { ctx.strokeStyle = 'rgba(31,95,191,.9)'; ctx.lineWidth = 3 * this.dpr; ctx.beginPath(); ctx.arc(this.X(n.p[0]), this.Y(n.p[1]), 16 * k / 2 + 6, 0, Math.PI * 2); ctx.stroke(); }
    }
  }

  /** Nearest link or junction to a click (CSS px). */
  hit(px: number, py: number): { kind: 'link' | 'node'; id: string } | null {
    const [x, y] = this.toWorld(px, py);
    let bestN: MNode | null = null, bn = Infinity;
    for (const n of this.m.nodes) { if (n.gate) continue; const d = Math.hypot(n.p[0] - x, n.p[1] - y); if (d < bn) { bn = d; bestN = n; } }
    if (bestN && bn < 11) return { kind: 'node', id: bestN.id };
    let bestL: MLink | null = null, bl = Infinity;
    for (const l of this.m.links) {
      for (let i = 1; i < l.poly.pts.length; i++) {
        const a = l.poly.pts[i - 1], b = l.poly.pts[i];
        const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2));
        const d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) - l.rowWidth / 2;
        if (d < bl) { bl = d; bestL = l; }
      }
    }
    if (bestL && bl < 4) return { kind: 'link', id: bestL.id };
    return null;
  }
}

export function heat(c: number): string {
  // green -> yellow -> red
  const t = Math.max(0, Math.min(1, c));
  const r = t < 0.5 ? Math.round(46 + (240 - 46) * (t / 0.5)) : Math.round(240 + (217 - 240) * ((t - 0.5) / 0.5));
  const g = t < 0.5 ? Math.round(158 + (180 - 158) * (t / 0.5)) : Math.round(180 + (58 - 180) * ((t - 0.5) / 0.5));
  const b = t < 0.5 ? Math.round(91 + (0 - 91) * (t / 0.5)) : Math.round(0 + (43 - 0) * ((t - 0.5) / 0.5));
  return `rgba(${r},${g},${b},0.85)`;
}
export type { Ped };
