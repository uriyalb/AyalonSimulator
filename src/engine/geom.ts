// Planar geometry helpers. Coordinates are local metres, x east, y north.
export type Pt = [number, number];

export interface Poly {
  pts: Pt[];
  cum: number[]; // cumulative length at each vertex
  len: number;
}

export function mkPoly(pts: Pt[]): Poly {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  return { pts, cum, len: cum[cum.length - 1] };
}

export interface At { x: number; y: number; dx: number; dy: number }

/** Point and unit tangent at arc length s (clamped). */
export function at(p: Poly, s: number): At {
  const { pts, cum } = p;
  if (s <= 0) return seg(pts[0], pts[1], 0);
  if (s >= p.len) return seg(pts[pts.length - 2], pts[pts.length - 1], 1);
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (cum[m] <= s) lo = m; else hi = m;
  }
  const L = cum[hi] - cum[lo];
  return seg(pts[lo], pts[hi], L > 0 ? (s - cum[lo]) / L : 0);
}

function seg(a: Pt, b: Pt, t: number): At {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
  return { x: a[0] + dx * t, y: a[1] + dy * t, dx: dx / L, dy: dy / L };
}

/** Offset a polyline sideways; d > 0 is to the left of the direction of travel. */
export function offset(pts: Pt[], d: number): Pt[] {
  if (d === 0) return pts.map((p) => [p[0], p[1]] as Pt);
  const n = pts.length, out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    // average of adjacent segment normals, mitred
    const n1 = normal(pts[Math.max(0, i - 1)], pts[Math.max(1, i)]);
    const n2 = normal(pts[Math.min(n - 2, i)], pts[Math.min(n - 1, i + 1)]);
    let nx = n1[0] + n2[0], ny = n1[1] + n2[1];
    const L = Math.hypot(nx, ny) || 1;
    nx /= L; ny /= L;
    const cos = Math.max(0.5, nx * n1[0] + ny * n1[1]);
    void a; void b;
    out.push([pts[i][0] + (nx * d) / cos, pts[i][1] + (ny * d) / cos]);
  }
  return out;
}

function normal(a: Pt, b: Pt): Pt {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
  return [-dy / L, dx / L];
}

/** Sub-polyline between arc lengths s0 and s1. */
export function cut(p: Poly, s0: number, s1: number): Pt[] {
  s0 = Math.max(0, s0); s1 = Math.min(p.len, s1);
  if (s1 <= s0) {
    const q = at(p, s0);
    return [[q.x, q.y], [q.x + q.dx * 0.01, q.y + q.dy * 0.01]];
  }
  const out: Pt[] = [];
  const a = at(p, s0);
  out.push([a.x, a.y]);
  for (let i = 1; i < p.pts.length - 1; i++) if (p.cum[i] > s0 && p.cum[i] < s1) out.push(p.pts[i]);
  const b = at(p, s1);
  out.push([b.x, b.y]);
  return out;
}

export function reverse(pts: Pt[]): Pt[] {
  return pts.slice().reverse();
}

/** Quadratic Bezier between two oriented end points, sampled. */
export function bezier(a: At, b: At, n = 10): Pt[] {
  // control point: intersection of the two tangent lines, else midpoint
  const den = a.dx * b.dy - a.dy * b.dx;
  let cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
  if (Math.abs(den) > 0.15) {
    const t = ((b.x - a.x) * b.dy - (b.y - a.y) * b.dx) / den;
    const D = Math.hypot(b.x - a.x, b.y - a.y);
    if (t > 0 && t < D * 1.5) { cx = a.x + a.dx * t; cy = a.y + a.dy * t; }
  }
  const out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([u * u * a.x + 2 * u * t * cx + t * t * b.x, u * u * a.y + 2 * u * t * cy + t * t * b.y]);
  }
  return out;
}

export function segIntersect(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) * o(a, b, d) < 0 && o(c, d, a) * o(c, d, b) < 0;
}

export function polysIntersect(p: Pt[], q: Pt[]): boolean {
  for (let i = 1; i < p.length; i++) for (let j = 1; j < q.length; j++) if (segIntersect(p[i - 1], p[i], q[j - 1], q[j])) return true;
  return false;
}

/** Signed angle from vector a to vector b in radians, CCW positive. */
export function turnAngle(ax: number, ay: number, bx: number, by: number): number {
  return Math.atan2(ax * by - ay * bx, ax * bx + ay * by);
}

/** Compass bearing (0 = north, clockwise) of a direction vector, degrees. */
export function bearing(dx: number, dy: number): number {
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

export function angDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export function distToPoly(p: Poly, x: number, y: number): { d: number; s: number; side: number } {
  let best = { d: Infinity, s: 0, side: 0 };
  for (let i = 1; i < p.pts.length; i++) {
    const a = p.pts[i - 1], b = p.pts[i];
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy;
    const t = L2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L2)) : 0;
    const cx = a[0] + t * dx, cy = a[1] + t * dy, d = Math.hypot(x - cx, y - cy);
    if (d < best.d) best = { d, s: p.cum[i - 1] + t * Math.sqrt(L2), side: Math.sign(dx * (y - a[1]) - dy * (x - a[0])) };
  }
  return best;
}

/** Cubic Hermite curve between two oriented end points (C1: leaves along a's heading, arrives along b's),
 * sampled about every `step` metres. Turns become arcs; a sideways shift becomes a gentle S. */
export function hermite(a: At, b: At, step = 0.8): Pt[] {
  const D = Math.hypot(b.x - a.x, b.y - a.y);
  const k = D / 3;
  const c1: Pt = [a.x + a.dx * k, a.y + a.dy * k], c2: Pt = [b.x - b.dx * k, b.y - b.dy * k];
  const n = Math.max(2, Math.ceil(D / step)), out: Pt[] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([
      u * u * u * a.x + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * b.x,
      u * u * u * a.y + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * b.y,
    ]);
  }
  return out;
}

/** Corner rounding (Chaikin), keeping the end points. */
export function smoothPts(pts: Pt[], passes = 2): Pt[] {
  let p = pts;
  for (let k = 0; k < passes && p.length > 2; k++) {
    const q: Pt[] = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i], b = p[i + 1];
      if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) continue;
      q.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
    }
    q.push(p[p.length - 1]);
    p = q;
  }
  return p;
}

/** Round each corner of a polyline with an arc of about radius R (cut back at most 45% of the adjacent
 * pieces), leaving straight runs untouched. Unlike Chaikin, long straight pieces are not pulled in. */
export function roundCorners(pts: Pt[], R: number, minTurn = 0.12): Pt[] {
  if (pts.length < 3) return pts;
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i], a = out[out.length - 1], b = pts[i + 1];
    const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu < 1e-6 || lv < 1e-6) continue;
    const th = Math.abs(Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy));
    if (th < minTurn) { out.push(p); continue; }
    const d = Math.min(R * Math.tan(th / 2), 0.45 * lu, 0.45 * lv);
    const s: At = { x: p[0] - (ux / lu) * d, y: p[1] - (uy / lu) * d, dx: ux / lu, dy: uy / lu };
    const e: At = { x: p[0] + (vx / lv) * d, y: p[1] + (vy / lv) * d, dx: vx / lv, dy: vy / lv };
    out.push(...hermite(s, e, 0.5));
  }
  out.push(pts[pts.length - 1]);
  return out;
}
