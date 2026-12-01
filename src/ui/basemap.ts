// Shared map for the three questions: GIS background + the block's streets drawn from their cross-sections.
import { at, offset, reverse, type Pt } from '../engine/geom';
import type { Block, Seg, Strip, StripKind } from '../model/block';
import { stripOffsets, treeDots, segName } from '../model/block';
import { junctionRadius } from './life';
import { gardenPaths } from '../model/walk';
import { lrtAlignment } from './lrt';
import { grainCanvas } from './paper';

export const C: Record<StripKind | 'land' | 'bld' | 'green' | 'road' | 'path', string> = {
  land: '#efece6', bld: '#dcd8d0', green: '#cfe2c4', road: '#f8f6f1',
  sidewalk: '#f8f6f1', lane: '#d8d8db', bus: '#bfe1d2', bike: '#bcdcf0', parking: '#cfd0d4', median: '#cfe2c4', planting: '#bcd8aa',
  lrt: '#ddcbe7', platform: '#f1e8f5', ramp: '#d8d8db', path: '#e9dcc0',
};

export type StripsOf = (seg: Seg) => Strip[];

export class BaseMap {
  cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D; B: Block;
  scale = 1; ox = 0; oy = 0; dpr = 1; bounds: [number, number, number, number];
  /** zoom (1 = the whole block) and the world point at the centre of the view */
  zoom = 1; cx = 0; cy = 0; private fitScale = 1;
  private bg: HTMLCanvasElement | null = null;
  /** the transform the cached background was drawn with (to scale it while a new one is pending) */
  private bgView = { scale: 1, ox: 0, oy: 0 };
  private bgTimer = 0;
  onView: (() => void) | null = null;
  stripsOf: StripsOf;

  constructor(cv: HTMLCanvasElement, B: Block, stripsOf: StripsOf) {
    this.cv = cv; this.ctx = cv.getContext('2d')!; this.B = B; this.stripsOf = stripsOf;
    const xs: number[] = [], ys: number[] = [];
    for (const s of B.segs) for (const p of s.poly.pts) { xs.push(p[0]); ys.push(p[1]); }
    this.bounds = [Math.min(...xs) - 8, Math.min(...ys) - 8, Math.max(...xs) + 8, Math.max(...ys) + 8];
  }
  /** Fit the view to these points (plus a margin in metres) instead of the whole network. */
  focus(pts: Pt[], margin = 25) {
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    this.bounds = [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin];
    this.resize();
  }
  resize() {
    const r = this.cv.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.cv.width = Math.round(r.width * this.dpr); this.cv.height = Math.round(r.height * this.dpr);
    const [x0, y0, x1, y1] = this.bounds;
    this.fitScale = Math.min(this.cv.width / (x1 - x0), this.cv.height / (y1 - y0));
    this.zoom = 1; this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
    this.applyView();
    this.bg = null;
  }
  private applyView() {
    this.scale = this.fitScale * this.zoom;
    this.ox = this.cv.width / 2 - this.cx * this.scale;
    this.oy = this.cv.height / 2 + this.cy * this.scale;
  }
  /** Zoom by a factor around a point on screen (CSS px), within 1x-6x; keep the view over the block. */
  zoomAt(f: number, px: number, py: number) {
    const w = this.toWorld(px, py);
    const z = Math.max(1, Math.min(6, this.zoom * f));
    this.zoom = z; this.scale = this.fitScale * z;
    // keep the world point under the pointer where it was
    this.cx = w[0] - (px * this.dpr - this.cv.width / 2) / this.scale;
    this.cy = w[1] + (py * this.dpr - this.cv.height / 2) / this.scale;
    this.clampView(); this.viewChanged();
  }
  /** Pan by screen px. */
  panBy(dx: number, dy: number) { this.cx -= (dx * this.dpr) / this.scale; this.cy += (dy * this.dpr) / this.scale; this.clampView(); this.viewChanged(); }
  fitView() { const [x0, y0, x1, y1] = this.bounds; this.zoom = 1; this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2; this.applyView(); this.viewChanged(); }
  private clampView() {
    const [x0, y0, x1, y1] = this.bounds, hw = this.cv.width / 2 / this.scale, hh = this.cv.height / 2 / this.scale;
    const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
    this.cx = Math.max(Math.min(mx, x0 + hw), Math.min(Math.max(mx, x1 - hw), this.cx));
    this.cy = Math.max(Math.min(my, y0 + hh), Math.min(Math.max(my, y1 - hh), this.cy));
    this.applyView();
  }
  /** The background is redrawn at the new scale once the view rests; until then the old one is scaled. */
  private viewChanged() {
    clearTimeout(this.bgTimer);
    this.bgTimer = window.setTimeout(() => { this.bg = null; }, 140);
    this.onView?.();
  }
  /** Inside the framed area (plus a margin): agents beyond it are not drawn. */
  inFrame(x: number, y: number, m = 10) { const [x0, y0, x1, y1] = this.bounds; return x >= x0 - m && x <= x1 + m && y >= y0 - m && y <= y1 + m; }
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
    // buildings: flat, no outlines, a faint offset print shadow
    ctx.fillStyle = 'rgba(60,50,30,.06)';
    for (const b of B.raw.background.buildings) { ctx.save(); ctx.translate(1.5 * this.dpr, 2 * this.dpr); this.path(flat(b), true, ctx); ctx.fill(); ctx.restore(); }
    ctx.fillStyle = C.bld;
    for (const b of B.raw.background.buildings) { this.path(flat(b), true, ctx); ctx.fill(); }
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
      const r = junctionRadius(B, this.stripsOf, id);
      if (r <= 0.5) continue;
      ctx.fillStyle = C.lane; ctx.beginPath(); ctx.arc(this.X(p[0]), this.Y(p[1]), r * k, 0, Math.PI * 2); ctx.fill();
    }
    // walking: the promenade along a boulevard's median, and the paths through the gardens
    ctx.strokeStyle = C.path; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const seg of B.segs) {
      const ss = this.stripsOf(seg), offs = stripOffsets(ss);
      let mi = -1;
      ss.forEach((x, i) => { if (x.kind === 'median' && x.width >= 3 && (mi < 0 || x.width > ss[mi].width + 0.01)) mi = i; });
      if (mi < 0) continue;
      ctx.lineWidth = Math.min(4, ss[mi].width * 0.45) * k; this.path(offset(seg.poly.pts, offs[mi]), false, ctx); ctx.stroke();
    }
    ctx.lineWidth = 2.4 * k;
    for (const w of gardenPaths(B)) { this.path(w, false, ctx); ctx.stroke(); }
    // light-rail tracks: one continuous alignment per direction (the same line the trams run on)
    for (const st of B.streets) {
      const L = B.cfg.streets[st].lrt;
      if (!L) continue;
      for (const dir of ['fwd', 'back'] as const) {
        const al = lrtAlignment(B, this.stripsOf, L, dir);
        if (!al) continue;
        ctx.strokeStyle = 'rgba(70,50,60,.6)'; ctx.lineWidth = Math.max(1, 0.16 * k);
        for (const g of [-0.72, 0.72]) { this.path(offset(al.pts, g), false, ctx); ctx.stroke(); }
      }
    }
    for (const seg of B.segs) {
      const ss = this.stripsOf(seg), offs = stripOffsets(ss);
      const pi = ss.findIndex((s) => s.kind === 'platform');
      if (pi >= 0) {
        const A = offset(seg.poly.pts, offs[pi] + ss[pi].width / 2), Bp = offset(seg.poly.pts, offs[pi] - ss[pi].width / 2);
        ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, 0.25 * k); this.path(A, false, ctx); ctx.stroke(); this.path(Bp, false, ctx); ctx.stroke();
      }
    }
    // existing trees (city canopy layer, 2024)
    ctx.fillStyle = 'rgba(70,130,60,.28)';
    const [bx0, by0, bx1, by1] = this.bounds;
    for (const t of treeDots(B.raw)) { if (t[0] < bx0 - 10 || t[0] > bx1 + 10 || t[1] < by0 - 10 || t[1] > by1 + 10) continue; ctx.beginPath(); ctx.arc(this.X(t[0]), this.Y(t[1]), 1.9 * k, 0, Math.PI * 2); ctx.fill(); }
    // lane arrows
    for (const seg of B.segs) {
      const ss = this.stripsOf(seg), offs = stripOffsets(ss);
      ss.forEach((s, i) => {
        if (!(s.kind === 'lane' || s.kind === 'bus') || !s.dir || s.dir === 'both') return;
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
    const done = new Set<string>(), boxes: [number, number, number, number][] = [];
    for (const seg of [...B.segs].sort((a, b) => b.len - a.len)) {
      const name = segName(B, seg);
      if (done.has(name) || seg.len < 50) continue;
      // skip a label that would overlap one already placed (rough box around the rotated text)
      { const q0 = at(seg.poly, seg.len / 2), half = (ctx.measureText(name).width / 2 + 6 * this.dpr), x = this.X(q0.x), y = this.Y(q0.y), bx: [number, number, number, number] = [x - half, y - half, x + half, y + half];
        if (boxes.some((o) => bx[0] < o[2] && bx[2] > o[0] && bx[1] < o[3] && bx[3] > o[1])) continue;
        boxes.push(bx); }
      done.add(name);
      const q = at(seg.poly, seg.len / 2), w = this.stripsOf(seg).reduce((a, s) => a + s.width, 0) / 2 + 4;
      let ang = Math.atan2(-q.dy, q.dx);
      if (ang > Math.PI / 2) ang -= Math.PI; if (ang < -Math.PI / 2) ang += Math.PI;
      ctx.save(); ctx.translate(this.X(q.x - q.dy * w), this.Y(q.y + q.dx * w)); ctx.rotate(ang);
      ctx.lineWidth = 3 * this.dpr; ctx.strokeStyle = C.land; ctx.strokeText(name, 0, 0);
      ctx.fillStyle = '#5d584e'; ctx.fillText(name, 0, 0); ctx.restore();
    }
    // light-rail stations (from the city's station layer)
    for (const st of B.streets) {
      const L = B.cfg.streets[st].lrt;
      if (!L?.station.p) continue;
      const seg = B.byId.get(L.station.seg!)!, on = this.stripsOf(seg).some((x) => x.kind === 'platform');
      const q = L.station.p, x = this.X(q[0]), y = this.Y(q[1]), r = 8 * this.dpr;
      ctx.globalAlpha = on ? 1 : 0.75;
      ctx.fillStyle = L.color; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2 * this.dpr; ctx.stroke();
      // the rail mode icon's glyph: a tram front
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.roundRect(x - r * 0.38, y - r * 0.55, r * 0.76, r * 0.95, r * 0.18); ctx.fill();
      ctx.fillStyle = L.color; ctx.fillRect(x - r * 0.26, y - r * 0.4, r * 0.52, r * 0.3);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.4 * this.dpr; ctx.beginPath(); ctx.moveTo(x - r * 0.3, y + r * 0.45); ctx.lineTo(x - r * 0.45, y + r * 0.7); ctx.moveTo(x + r * 0.3, y + r * 0.45); ctx.lineTo(x + r * 0.45, y + r * 0.7); ctx.stroke();
      ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.font = `700 ${Math.round(12 * this.dpr)}px Rubik, Heebo, Arial`;
      const label = `תחנת ${L.station.name}${on ? '' : ' (מתוכננת)'}`;
      ctx.lineWidth = 3 * this.dpr; ctx.strokeStyle = C.land; ctx.strokeText(label, x, y - r - 5 * this.dpr);
      ctx.fillStyle = L.color; ctx.fillText(label, x, y - r - 5 * this.dpr);
      ctx.globalAlpha = 1;
    }
    // the block is the subject: everything outside its outline fades toward the paper, with a soft edge
    if (B.boundary.length > 2) {
      const ring = (grow: number) => offsetRing(B.boundary, grow);
      for (const [grow, a] of [[0, 0.1], [6, 0.1], [14, 0.1], [26, 0.12]] as [number, number][]) {
        ctx.save(); ctx.beginPath(); ctx.rect(0, 0, c.width, c.height);
        const r = ring(grow); r.forEach((p, i) => (i ? ctx.lineTo(this.X(p[0]), this.Y(p[1])) : ctx.moveTo(this.X(p[0]), this.Y(p[1])))); ctx.closePath();
        ctx.fillStyle = `rgba(239,236,230,${a})`; ctx.fill('evenodd'); ctx.restore();
      }
    }
    grainCanvas(ctx, c.width, c.height, 0.06);
    this.bg = c;
  }

  drawBase() {
    if (!this.bg) { this.drawBg(); this.bgView = { scale: this.scale, ox: this.ox, oy: this.oy }; }
    const v = this.bgView, k = this.scale / v.scale;
    if (Math.abs(k - 1) < 1e-6 && Math.abs(v.ox - this.ox) < 0.01 && Math.abs(v.oy - this.oy) < 0.01) { this.ctx.drawImage(this.bg!, 0, 0); return; }
    // while zooming or panning: the old background, moved and scaled (redrawn sharp when the view rests)
    this.ctx.fillStyle = C.land; this.ctx.fillRect(0, 0, this.cv.width, this.cv.height);
    this.ctx.drawImage(this.bg!, this.ox - v.ox * k, this.oy - v.oy * k, this.bg!.width * k, this.bg!.height * k);
  }
  /** A soft band along segments (selection / hover), instead of a hard outline. */
  halo(segs: Seg[], col = 'rgba(17,18,20,.14)', extra = 6) {
    const c = this.ctx; c.save(); c.strokeStyle = col; c.lineCap = 'round'; c.lineJoin = 'round';
    for (const s of segs) { const w = this.stripsOf(s).reduce((a, x) => a + x.width, 0); c.lineWidth = (w + extra) * this.scale; this.path(s.poly.pts); c.stroke(); }
    c.restore();
  }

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

/** A closed ring grown outward by d metres (vertices pushed away from the centroid; fine for convex-ish blocks). */
function offsetRing(ring: Pt[], d: number): Pt[] {
  if (!d) return ring;
  let cx = 0, cy = 0; for (const p of ring) { cx += p[0]; cy += p[1]; } cx /= ring.length; cy /= ring.length;
  return ring.map((p) => { const dx = p[0] - cx, dy = p[1] - cy, L = Math.hypot(dx, dy) || 1; return [p[0] + (dx / L) * d, p[1] + (dy / L) * d] as Pt; });
}
