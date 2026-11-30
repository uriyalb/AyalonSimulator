// Shared map for the three questions: GIS background + the block's streets drawn from their cross-sections.
import { at, offset, reverse, type Pt } from '../engine/geom';
import type { Block, Seg, Strip, StripKind } from '../model/block';
import { stripOffsets, treeDots } from '../model/block';

export const C: Record<StripKind | 'land' | 'bld' | 'green' | 'road', string> = {
  land: '#f1ede3', bld: '#e3ded4', green: '#cfe6b8', road: '#ffffff',
  sidewalk: '#faf8f3', lane: '#d6d9de', bus: '#f2c4bd', bike: '#a9dcb8', parking: '#c9cdd3', median: '#c6e0ae', planting: '#b5d79b',
};

export type StripsOf = (seg: Seg) => Strip[];

export class BaseMap {
  cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; B: Block;
  scale = 1; ox = 0; oy = 0; dpr = 1; bounds: [number, number, number, number];
  private bg: HTMLCanvasElement | null = null;
  stripsOf: StripsOf;

  constructor(cv: HTMLCanvasElement, B: Block, stripsOf: StripsOf) {
    this.cv = cv; this.ctx = cv.getContext('2d')!; this.B = B; this.stripsOf = stripsOf;
    const xs: number[] = [], ys: number[] = [];
    for (const s of B.segs) for (const p of s.poly.pts) { xs.push(p[0]); ys.push(p[1]); }
    this.bounds = [Math.min(...xs) - 8, Math.min(...ys) - 8, Math.max(...xs) + 8, Math.max(...ys) + 8];
  }
  resize() {
    const r = this.cv.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.cv.width = Math.round(r.width * this.dpr); this.cv.height = Math.round(r.height * this.dpr);
    const [x0, y0, x1, y1] = this.bounds;
    this.scale = Math.min(this.cv.width / (x1 - x0), this.cv.height / (y1 - y0));
    this.ox = this.cv.width / 2 - ((x0 + x1) / 2) * this.scale;
    this.oy = this.cv.height / 2 + ((y0 + y1) / 2) * this.scale;
    this.bg = null;
  }
  invalidate() { this.bg = null; }
  X(x: number) { return this.ox + x * this.scale; }
  Y(y: number) { return this.oy - y * this.scale; }
  toWorld(px: number, py: number): Pt { return [(px * this.dpr - this.ox) / this.scale, -(py * this.dpr - this.oy) / this.scale]; }
  path(pts: Pt[], close = false, ctx = this.ctx) {
    ctx.beginPath();
    pts.forEach((p, i) => (i ? ctx.lineTo(this.X(p[0]), this.Y(p[1])) : ctx.moveTo(this.X(p[0]), this.Y(p[1]))));
    if (close) ctx.closePath();
  }

  /** Lateral offset of a strip of the given kind serving direction dir (agents are drawn on it). */
  laneOffset(seg: Seg, kind: StripKind, dir?: 'fwd' | 'back'): number | null {
    const ss = this.stripsOf(seg), off = stripOffsets(ss);
    const i = ss.findIndex((s) => s.kind === kind && (!dir || s.dir === dir || s.dir === 'both'));
    return i >= 0 ? off[i] : null;
  }

  private drawBg() {
    const c = document.createElement('canvas');
    c.width = this.cv.width; c.height = this.cv.height;
    const ctx = c.getContext('2d')!, k = this.scale, B = this.B;
    const flat = (f: number[]): Pt[] => { const o: Pt[] = []; for (let i = 0; i < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; };
    ctx.fillStyle = C.land; ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = C.green;
    for (const g of B.raw.background.green) { this.path(flat(g), true, ctx); ctx.fill(); }
    ctx.strokeStyle = C.road; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const s of B.raw.background.streets) { ctx.lineWidth = (s.type === 'שדרות' ? 22 : 12) * k; this.path(flat(s.pts), false, ctx); ctx.stroke(); }
    ctx.fillStyle = 'rgba(60,50,30,.10)';
    for (const b of B.raw.background.buildings) { ctx.save(); ctx.translate(2 * this.dpr, 2.5 * this.dpr); this.path(flat(b), true, ctx); ctx.fill(); ctx.restore(); }
    ctx.fillStyle = C.bld; ctx.strokeStyle = '#d4cec2'; ctx.lineWidth = 1;
    for (const b of B.raw.background.buildings) { this.path(flat(b), true, ctx); ctx.fill(); ctx.stroke(); }
    // streets: sidewalks first, then the carriageway, then junction discs
    for (const pass of [['sidewalk', 'planting'], ['median', 'lane', 'bus', 'bike', 'parking']]) {
      for (const seg of B.segs) {
        const ss = this.stripsOf(seg), offs = stripOffsets(ss);
        ss.forEach((s, i) => {
          if (!pass.includes(s.kind)) return;
          const A = offset(seg.poly.pts, offs[i] + s.width / 2), Bp = offset(seg.poly.pts, offs[i] - s.width / 2);
          ctx.fillStyle = C[s.kind]; this.path([...A, ...reverse(Bp)], true, ctx); ctx.fill();
        });
      }
    }
    for (const [id, p] of B.nodes) {
      if (B.gates.has(id)) continue;
      const segs = B.segs.filter((s) => s.a === id || s.b === id);
      if (segs.length < 2) continue;
      const r = Math.max(...segs.map((s) => { const ss = this.stripsOf(s); const side = ss[0].kind === 'sidewalk' ? ss[0].width : 0; return ss.reduce((a, x) => a + x.width, 0) / 2 - side; }));
      if (r <= 0.5) continue;
      ctx.fillStyle = C.lane; ctx.beginPath(); ctx.arc(this.X(p[0]), this.Y(p[1]), r * k, 0, Math.PI * 2); ctx.fill();
    }
    // existing trees (city canopy layer, 2024)
    ctx.fillStyle = 'rgba(70,130,60,.28)';
    const [bx0, by0, bx1, by1] = this.bounds;
    for (const t of treeDots(B.raw)) { if (t[0] < bx0 - 10 || t[0] > bx1 + 10 || t[1] < by0 - 10 || t[1] > by1 + 10) continue; ctx.beginPath(); ctx.arc(this.X(t[0]), this.Y(t[1]), 1.9 * k, 0, Math.PI * 2); ctx.fill(); }
    // lane arrows
    for (const seg of B.segs) {
      const ss = this.stripsOf(seg), offs = stripOffsets(ss);
      ss.forEach((s, i) => {
        if (!(s.kind === 'lane' || s.kind === 'bus') || !s.dir) return;
        const line = offset(seg.poly.pts, offs[i]);
        const pl = { pts: line } as { pts: Pt[] };
        const n = Math.max(1, Math.floor(seg.len / 45));
        for (let j = 0; j < n; j++) {
          const q = at(polyOf(pl.pts), (seg.len * (j + 0.5)) / n);
          const d = s.dir === 'back' ? -1 : 1, z = 1.1;
          ctx.strokeStyle = s.kind === 'bus' ? '#b5473b' : '#8d949e'; ctx.lineWidth = Math.max(1, 0.35 * k);
          ctx.beginPath();
          ctx.moveTo(this.X(q.x - d * q.dx * z - q.dy * z), this.Y(q.y - d * q.dy * z + q.dx * z));
          ctx.lineTo(this.X(q.x + d * q.dx * z * 0.6), this.Y(q.y + d * q.dy * z * 0.6));
          ctx.lineTo(this.X(q.x - d * q.dx * z + q.dy * z), this.Y(q.y - d * q.dy * z - q.dx * z));
          ctx.stroke();
        }
      });
    }
    // labels
    ctx.font = `${Math.round(12 * this.dpr)}px Heebo, Arial, sans-serif`; ctx.textAlign = 'center';
    const done = new Set<string>();
    for (const seg of [...B.segs].sort((a, b) => b.len - a.len)) {
      const name = seg.street === 'arm' ? seg.arm!.name : seg.street === 'lev' ? B.cfg.lev.name : B.cfg.streets[seg.street].name;
      if (done.has(name) || seg.len < 50) continue;
      done.add(name);
      const q = at(seg.poly, seg.len / 2), w = this.stripsOf(seg).reduce((a, s) => a + s.width, 0) / 2 + 4;
      let ang = Math.atan2(-q.dy, q.dx);
      if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
      ctx.save(); ctx.translate(this.X(q.x - q.dy * w), this.Y(q.y + q.dx * w)); ctx.rotate(ang);
      ctx.lineWidth = 3 * this.dpr; ctx.strokeStyle = C.land; ctx.strokeText(name, 0, 0);
      ctx.fillStyle = '#5d584e'; ctx.fillText(name, 0, 0); ctx.restore();
    }
    this.bg = c;
  }

  drawBase() { if (!this.bg) this.drawBg(); this.ctx.drawImage(this.bg!, 0, 0); }

  /** Outline a segment's whole cross-section (selection). */
  outline(seg: Seg, col: string) {
    const ss = this.stripsOf(seg), half = ss.reduce((a, x) => a + x.width, 0) / 2;
    const c = this.ctx; c.strokeStyle = col; c.lineWidth = 3 * this.dpr;
    this.path([...offset(seg.poly.pts, half), ...reverse(offset(seg.poly.pts, -half))], true); c.stroke();
  }
  dot(x: number, y: number, r: number, col: string) { const c = this.ctx; c.fillStyle = col; c.beginPath(); c.arc(this.X(x), this.Y(y), r, 0, Math.PI * 2); c.fill(); }
  rect(x: number, y: number, dx: number, dy: number, len: number, w: number, col: string) {
    const c = this.ctx, k = this.scale;
    c.save(); c.translate(this.X(x), this.Y(y)); c.rotate(Math.atan2(-dy, dx)); c.fillStyle = col; c.fillRect(-len * k, (-w / 2) * k, len * k, w * k); c.restore();
  }

  /** Nearest segment of the block (not arms) to a click. */
  hitSeg(px: number, py: number, filter: (s: Seg) => boolean): Seg | null {
    const [x, y] = this.toWorld(px, py);
    let best: Seg | null = null, bd = Infinity;
    for (const s of this.B.segs) {
      if (!filter(s)) continue;
      for (let i = 1; i < s.poly.pts.length; i++) {
        const a = s.poly.pts[i - 1], b = s.poly.pts[i], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2));
        const d = Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy) - this.stripsOf(s).reduce((q, z) => q + z.width, 0) / 2;
        if (d < bd) { bd = d; best = s; }
      }
    }
    return bd < 6 ? best : null;
  }
}

import { mkPoly } from '../engine/geom';
const cache = new WeakMap<Pt[], ReturnType<typeof mkPoly>>();
export function polyOf(pts: Pt[]) { let p = cache.get(pts); if (!p) { p = mkPoly(pts); cache.set(pts, p); } return p; }
