// The city map behind the block and question pickers: one canvas that stays on screen between them,
// with a camera that eases toward a block on hover, flies into it on selection, and frames a question's
// map before the question page takes over. Layers are Path2D in world metres, drawn with one transform,
// so zooming every frame stays cheap.
import type { Pt } from '../engine/geom';
import type { Block } from '../model/block';
import { isStreet, isInner } from '../model/block';
import { gardenPolys, gardenPaths, promenadeOffset } from '../model/walk';
import { offset } from '../engine/geom';
import { BLOCKS, getBlock, type BlockEntry } from '../app/blocks';
import { tween, ease, DUR } from './motion';
import { C } from './basemap';
import { COL } from './draw';

interface Overview { origin: [number, number]; bbox: number[]; streets: { t: number; p: number[] }[]; green: number[][]; beaches: number[][]; buildings: number[][]; sea?: number[] }
interface Cam { cx: number; cy: number; z: number }
export type QuestionId = 'lanes' | 'parking' | 'paths';

const flat = (f: number[]): Pt[] => { const o: Pt[] = []; for (let i = 0; i < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; };
function polyPath(p: Path2D, pts: Pt[], close: boolean) { pts.forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1]))); if (close) p.closePath(); }

export class Stage {
  private static inst: Stage | null = null;
  static get() { return (Stage.inst ??= new Stage()); }

  cv: HTMLCanvasElement; ctx: CanvasRenderingContext2D;
  private ov: Overview | null = null;
  private layers: Record<string, Path2D> = {};
  private kx = 1; private ky = 110574;
  private cam: Cam = { cx: 0, cy: 0, z: 0.4 };
  private dpr = 1; private W = 0; private H = 0;
  private outlines = new Map<string, { path: Path2D; ring: Pt[]; c: Pt }>();
  /** per block: its streets as transit-map lines, and the question highlights (block metres + shift) */
  private nets = new Map<string, { shift: Pt; net: Path2D[]; netCol: string[]; q: Record<QuestionId, { path: Path2D; col: string; w: number; fill?: Path2D }[]> }>();
  private hover: string | null = null; private hoverA = new Map<string, number>();
  private focusId: string | null = null;
  private q: QuestionId | null = null; private qA = 0;
  private netA = 0;
  private dirty = true;
  /** the screen area the camera should frame into (px from each edge): cards cover part of the stage */
  inset = { top: 0, bottom: 0, start: 0, end: 0 };
  onPick: ((id: string) => void) | null = null;
  onHover: ((id: string | null) => void) | null = null;

  private constructor() {
    this.cv = document.createElement('canvas');
    this.cv.className = 'stage off';
    this.cv.setAttribute('aria-hidden', 'true');
    document.body.prepend(this.cv);
    this.ctx = this.cv.getContext('2d')!;
    window.addEventListener('resize', () => { this.resize(); this.reframe(); });
    this.resize();
    this.cv.addEventListener('pointermove', (e) => {
      if (this.focusId) return;
      const id = this.hit(e.clientX, e.clientY);
      this.cv.style.cursor = id ? 'pointer' : 'default';
      if (id !== this.hover) this.onHover?.(id);
    });
    this.cv.addEventListener('pointerleave', () => { if (!this.focusId && this.hover) this.onHover?.(null); });
    this.cv.addEventListener('click', (e) => { if (this.focusId) return; const id = this.hit(e.clientX, e.clientY); if (id) this.onPick?.(id); });
    const loop = () => { if (this.dirty && !this.cv.classList.contains('off')) { this.dirty = false; this.draw(); } requestAnimationFrame(loop); };
    requestAnimationFrame(loop);
  }

  async ready() {
    if (this.ov) return;
    this.ov = (await import('../../blocks/overview.json')).default as unknown as Overview;
    const [lon0, lat0] = this.ov.origin;
    this.kx = Math.cos((lat0 * Math.PI) / 180) * 111320;
    const L = (k: string) => (this.layers[k] = new Path2D());
    if (this.ov.sea) polyPath(L('sea'), flat(this.ov.sea), true);
    const beach = L('beach'); for (const g of this.ov.beaches) polyPath(beach, flat(g), true);
    const green = L('green'); for (const g of this.ov.green) polyPath(green, flat(g), true);
    const st0 = L('st0'), st1 = L('st1');
    for (const s of this.ov.streets) polyPath(s.t ? st1 : st0, flat(s.p), false);
    const bld = L('bld'); for (const b of this.ov.buildings) polyPath(bld, flat(b), true);
    for (const e of BLOCKS) {
      const ring = e.area.boundaryPolygon.map((ll) => this.toWorld(ll));
      const path = new Path2D(); polyPath(path, ring, true);
      const c: Pt = [ring.reduce((a, p) => a + p[0], 0) / ring.length, ring.reduce((a, p) => a + p[1], 0) / ring.length];
      this.outlines.set(e.id, { path, ring, c });
    }
    this.dirty = true;
    // the blocks' streets come a little later (their maps load on demand)
    for (const e of BLOCKS) getBlock(e.id).then((B) => { this.addBlock(e, B); tween('net', 500, (p) => { this.netA = p; this.dirty = true; }, ease.out); });
  }
  private toWorld(ll: [number, number]): Pt { const [lon0, lat0] = this.ov!.origin; return [(ll[0] - lon0) * this.kx, (ll[1] - lat0) * this.ky]; }

  /** Lines for a block: its decision streets in their mode colours, and what each question is about. */
  private addBlock(e: BlockEntry, B: Block) {
    const shift = this.toWorld(B.raw.origin);
    const line = (pts: Pt[]) => { const p = new Path2D(); polyPath(p, pts, false); return p; };
    const net: Path2D[] = [], netCol: string[] = [];
    for (const st of B.streets) {
      const c = B.cfg.streets[st], s = c.today;
      const col = c.lrt ? COL.tram : s.busFwd || s.busBack ? COL.bus : s.bike ? COL.bike : COL.car[1];
      for (const seg of B.bySt[st]) { net.push(line(seg.poly.pts)); netCol.push(col); }
    }
    const lanes = B.segs.filter(isStreet).map((sg) => ({ path: line(sg.poly.pts), col: COL.bus, w: 9 }));
    const parking = B.cfg.points.flatMap((p) => p.segs).map((id) => B.byId.get(id)).filter(Boolean).map((sg) => ({ path: line(sg!.poly.pts), col: COL.search, w: 7 }));
    for (const sg of B.inners) if (!B.cfg.points.some((p) => p.segs.includes(sg.id))) parking.push({ path: line(sg.poly.pts), col: COL.search, w: 4 });
    const gardens = new Path2D(); for (const g of gardenPolys(B)) polyPath(gardens, g, true);
    const paths = gardenPaths(B).map((w) => ({ path: line(w), col: COL.ped, w: 2.5 }));
    const prom = B.segs.filter((sg) => !isInner(sg)).map((sg) => ({ sg, o: promenadeOffset(B, sg) })).filter((x) => x.o !== null).map((x) => ({ path: line(offset(x.sg.poly.pts, x.o!)), col: COL.ped, w: 3.5 }));
    this.nets.set(e.id, { shift, net, netCol, q: { lanes, parking, paths: [{ path: new Path2D(), col: COL.ped, w: 0, fill: gardens }, ...paths, ...prom] } });
    this.dirty = true;
  }

  show() { this.cv.classList.remove('off'); this.dirty = true; }
  hide() { this.cv.classList.add('off'); }
  get visible() { return !this.cv.classList.contains('off'); }
  private resize() {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.W = window.innerWidth; this.H = window.innerHeight;
    this.cv.width = Math.round(this.W * this.dpr); this.cv.height = Math.round(this.H * this.dpr);
    this.dirty = true;
  }

  // ---------------- camera ----------------
  /** The camera that fits world bounds into the free screen area (outside the cards). */
  private fit(b: [number, number, number, number], margin = 40): Cam {
    const { top, bottom, start, end } = this.inset;
    const w = Math.max(120, this.W - start - end - 2 * margin), h = Math.max(120, this.H - top - bottom - 2 * margin);
    const z = Math.min(w / (b[2] - b[0]), h / (b[3] - b[1]));
    // centre of the free area, in px from the screen centre (RTL: "start" is the right side)
    const fx = (end - start) / 2, fy = (top - bottom) / 2;
    return { cx: (b[0] + b[2]) / 2 - fx / z, cy: (b[1] + b[3]) / 2 + fy / z, z };
  }
  private boundsOf(ids: string[], pad = 0): [number, number, number, number] {
    const pts = ids.flatMap((id) => this.outlines.get(id)?.ring ?? []);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    return [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) + pad, Math.max(...ys) + pad];
  }
  private target: () => Cam = () => this.cam;
  private reframe() { this.cam = this.target(); this.dirty = true; }
  private fly(to: Cam, dur: number, curve = ease.io) {
    const from = { ...this.cam };
    return tween('cam', dur, (p) => {
      // zoom in log space and centre linearly: reads as one smooth move
      this.cam = { cx: from.cx + (to.cx - from.cx) * p, cy: from.cy + (to.cy - from.cy) * p, z: Math.exp(Math.log(from.z) + (Math.log(to.z) - Math.log(from.z)) * p) };
      this.dirty = true;
    }, curve);
  }
  /** Home: all the blocks in view. */
  home(animate: boolean) {
    this.focusId = null; this.setQuestion(null);
    this.target = () => this.fit(this.boundsOf(BLOCKS.map((b) => b.id), 160), 30);
    return animate ? this.fly(this.target(), DUR.cam + 150) : (this.reframe(), Promise.resolve(true));
  }
  /** A block filling the free area. */
  block(id: string, animate: boolean) {
    this.focusId = id; this.hover = null;
    this.target = () => this.fit(this.boundsOf([id], 70), 24);
    return animate ? this.fly(this.target(), DUR.cam + 150) : (this.reframe(), Promise.resolve(true));
  }
  /** Frame a block-local bounding box (the question page's map view), for the hand-off to the page. */
  frameLocal(id: string, local: [number, number, number, number], B: Block) {
    const s = this.toWorld(B.raw.origin);
    this.inset = { top: 0, bottom: 0, start: 0, end: 0 };
    return this.fly(this.fit([local[0] + s[0], local[1] + s[1], local[2] + s[0], local[3] + s[1]], 0), DUR.cam, ease.io);
  }
  /** Hover on the home map (or its card): the camera leans a little toward the block. */
  setHover(id: string | null) {
    if (this.focusId || id === this.hover) return;
    this.hover = id;
    for (const b of BLOCKS) {
      const from = this.hoverA.get(b.id) ?? 0, to = id === null ? 0 : b.id === id ? 1 : -1;
      tween('h:' + b.id, DUR.ui, (p) => { this.hoverA.set(b.id, from + (to - from) * p); this.dirty = true; }, ease.out);
    }
    const home = this.target();
    if (!id) { this.fly(home, 450, ease.out); return; }
    const c = this.outlines.get(id)!.c;
    this.fly({ cx: home.cx + (c[0] - home.cx) * 0.12, cy: home.cy + (c[1] - home.cy) * 0.12, z: home.z * 1.1 }, 450, ease.out);
  }
  /** Highlight what a question is about (on the block screen). */
  setQuestion(q: QuestionId | null) {
    if (q === this.q && q !== null) return;
    const from = this.qA;
    if (q) this.q = q;
    tween('q', DUR.ui, (p) => { this.qA = q ? from + (1 - from) * p : from * (1 - p); if (!q && p >= 1) this.q = null; this.dirty = true; }, ease.out);
  }

  private hit(x: number, y: number): string | null {
    const s = this.dpr * this.cam.z, ox = this.dpr * this.W / 2 - this.cam.cx * s, oy = this.dpr * this.H / 2 + this.cam.cy * s;
    const wx = (x * this.dpr - ox) / s, wy = -(y * this.dpr - oy) / s;
    for (const [id, o] of this.outlines) if (this.ctx.isPointInPath(o.path, wx, wy) || Math.hypot(wx - o.c[0], wy - o.c[1]) < 22 / this.cam.z) return id;
    return null;
  }

  // ---------------- drawing ----------------
  private draw() {
    const c = this.ctx, d = this.dpr, s = d * this.cam.z;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.fillStyle = C.land; c.fillRect(0, 0, this.cv.width, this.cv.height);
    if (!this.ov) return;
    const ox = d * this.W / 2 - this.cam.cx * s, oy = d * this.H / 2 + this.cam.cy * s;
    c.setTransform(s, 0, 0, -s, ox, oy);
    const px = (n: number) => (n * d) / s; // screen px -> metres at this zoom
    if (this.layers.sea) { c.fillStyle = '#cdd9dc'; c.fill(this.layers.sea); }
    c.fillStyle = '#ece2cc'; c.fill(this.layers.beach);
    c.fillStyle = C.green; c.fill(this.layers.green);
    c.lineCap = 'round'; c.lineJoin = 'round'; c.strokeStyle = C.road;
    c.lineWidth = Math.max(12, px(2)); c.stroke(this.layers.st0);
    c.lineWidth = Math.max(22, px(3)); c.stroke(this.layers.st1);
    c.fillStyle = C.bld; c.fill(this.layers.bld);
    // the data ends at its box: fade it into the paper instead of a hard edge
    const bb = this.ov.bbox, [lo, la] = this.ov.origin, X0 = (bb[0] - lo) * this.kx, X1 = (bb[2] - lo) * this.kx, Y0 = (bb[1] - la) * this.ky, Y1 = (bb[3] - la) * this.ky;
    const F = 220, far = 1e5;
    const band = (x0: number, y0: number, x1: number, y1: number, gx0: number, gy0: number, gx1: number, gy1: number) => {
      const g = c.createLinearGradient(gx0, gy0, gx1, gy1); g.addColorStop(0, 'rgba(239,236,230,0)'); g.addColorStop(1, C.land);
      c.fillStyle = g; c.fillRect(x0, y0, x1 - x0, y1 - y0);
    };
    band(X1 - F, -far, X1, far, X1 - F, 0, X1, 0); band(X0, -far, X0 + F, far, X0 + F, 0, X0, 0);
    band(-far, Y1 - F, far, Y1, 0, Y1 - F, 0, Y1); band(-far, Y0, far, Y0 + F, 0, Y0 + F, 0, Y0);
    c.fillStyle = C.land; c.fillRect(X1, -far, far, 2 * far); c.fillRect(-far, -far, X0 + far, 2 * far); c.fillRect(-far, Y1, 2 * far, far); c.fillRect(-far, -far, 2 * far, Y0 + far);
    // the blocks' streets as transit-map lines
    for (const [id, n] of this.nets) {
      const h = this.hoverA.get(id) ?? 0, focus = this.focusId === id;
      const a = this.netA * (this.focusId && !focus ? 0.25 : h < 0 ? 0.35 : 0.85);
      c.save(); c.translate(n.shift[0], n.shift[1]);
      c.globalAlpha = a * (focus ? 1 - 0.6 * this.qA : 1);
      n.net.forEach((p, i) => { c.strokeStyle = n.netCol[i]; c.lineWidth = Math.max(7, px(focus ? 5 : 3.5)); c.stroke(p); });
      // the question being hovered
      if (focus && this.q && this.qA > 0) {
        c.globalAlpha = this.qA;
        for (const l of n.q[this.q]) {
          if (l.fill) { c.fillStyle = 'rgba(252,102,144,.28)'; c.fill(l.fill); continue; }
          c.strokeStyle = l.col; c.lineWidth = Math.max(l.w, px(3)); c.stroke(l.path);
        }
      }
      c.restore();
    }
    // block outlines
    for (const [id, o] of this.outlines) {
      const h = this.hoverA.get(id) ?? 0, focus = this.focusId === id;
      if (this.focusId && !focus) continue;
      c.globalAlpha = h < 0 ? 0.45 : 1;
      if (h > 0 || focus) { c.strokeStyle = 'rgba(17,18,20,.14)'; c.lineWidth = px(14 * Math.max(h, focus ? 1 : 0)); c.stroke(o.path); }
      c.strokeStyle = '#111214'; c.lineWidth = px(2.5 + 1.5 * Math.max(0, h)); c.setLineDash(focus ? [] : [px(7), px(5)]); c.stroke(o.path); c.setLineDash([]);
      c.globalAlpha = 1;
    }
    // labels (screen space)
    c.setTransform(1, 0, 0, 1, 0, 0);
    if (!this.focusId) for (const e of BLOCKS) {
      const o = this.outlines.get(e.id)!, h = this.hoverA.get(e.id) ?? 0;
      const x = ox + o.c[0] * s, y = oy - o.c[1] * s;
      c.font = `700 ${Math.round(15 * d)}px Rubik, Heebo, sans-serif`;
      const w = c.measureText(e.cfg.name).width + 22 * d, hh = 30 * d;
      c.globalAlpha = h < 0 ? 0.55 : 1;
      c.fillStyle = h > 0 ? '#111214' : '#fdfcfa';
      c.beginPath(); c.roundRect(x - w / 2, y - hh / 2, w, hh, hh / 2); c.fill();
      c.fillStyle = h > 0 ? '#fdfcfa' : '#111214'; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(e.cfg.name, x, y + d);
      c.globalAlpha = 1;
    }
  }
}
