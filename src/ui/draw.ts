// Drawing primitives shared by the map and its legend, so a symbol in the legend is the same drawing
// as on the map. Units: ctx pixels; k = pixels per metre.

// One colour per mode (see docs/design.md); private cars stay graphite so transit and active modes stand out.
export const COL = {
  car: ['#2f3238', '#3a3d44', '#474b53', '#2b3442', '#3f3a38', '#555a63', '#333a46'],
  bus: '#1e9066', tram: '#7b3fa0', bike: '#007ec6', ped: '#fc6690',
  search: '#f2a900', gaveup: '#c4271a', parked: '#9a9ca3', free: '#1e9066', garage: '#5b3cc4',
};

/** Status colours (same values as the CSS tokens --good / --bad / --park / --ink). */
export const TOK = { good: '#1e9066', bad: '#e0321b', park: '#f2a900', ink: '#111214', mute: '#62656b', paper: '#efece6' };
/** Walking-time ramp, one hue (pale pink -> walk pink -> deep magenta): t = 0..1. */
export function walkRamp(t: number): string {
  const u = Math.max(0, Math.min(1, t));
  const stops: [number, number, number][] = [[250, 196, 214], [252, 102, 144], [146, 22, 86]];
  const k = u < 0.5 ? u / 0.5 : (u - 0.5) / 0.5, [a, b] = u < 0.5 ? [stops[0], stops[1]] : [stops[1], stops[2]];
  return `rgb(${Math.round(a[0] + (b[0] - a[0]) * k)},${Math.round(a[1] + (b[1] - a[1]) * k)},${Math.round(a[2] + (b[2] - a[2]) * k)})`;
}

function rrect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
  c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
  c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y);
  c.closePath();
}

/** A vehicle seen from above, its front at (x, y), heading ang (canvas radians). */
export function vehicle(c: CanvasRenderingContext2D, x: number, y: number, ang: number, len: number, w: number, k: number, col: string, kind: 'car' | 'bus' | 'tram' = 'car', alpha = 1, halo?: string) {
  const L = len * k, Wd = w * k;
  c.save();
  c.globalAlpha = alpha;
  c.translate(x, y); c.rotate(ang);
  if (halo) { c.fillStyle = halo; rrect(c, -L - 2.2 * k, -Wd / 2 - 1.6 * k, L + 4.4 * k, Wd + 3.2 * k, 2 * k); c.fill(); }
  // shadow
  c.fillStyle = 'rgba(0,0,0,.12)'; rrect(c, -L + 0.2 * k, -Wd / 2 + 0.3 * k, L, Wd, Wd * 0.3); c.fill();
  c.fillStyle = col; rrect(c, -L, -Wd / 2, L, Wd, kind === 'car' ? Wd * 0.32 : Wd * 0.18); c.fill();
  if (L > 7) {
    if (kind === 'car') {
      // windscreen and roof
      c.fillStyle = 'rgba(200,220,240,.55)'; rrect(c, -L * 0.36, -Wd * 0.36, L * 0.12, Wd * 0.72, Wd * 0.1); c.fill();
      c.fillStyle = 'rgba(0,0,0,.22)'; rrect(c, -L * 0.72, -Wd * 0.38, L * 0.36, Wd * 0.76, Wd * 0.14); c.fill();
    } else {
      c.fillStyle = 'rgba(255,255,255,.55)';
      c.fillRect(-L + 0.8 * k, -Wd / 2 + 0.35 * k, L - 1.6 * k, Math.max(1, 0.35 * k));
      c.fillRect(-L + 0.8 * k, Wd / 2 - 0.7 * k, L - 1.6 * k, Math.max(1, 0.35 * k));
      c.fillStyle = 'rgba(200,220,240,.8)'; c.fillRect(-Math.max(1.5, 0.5 * k), -Wd * 0.38, Math.max(1.5, 0.5 * k), Wd * 0.76);
    }
  }
  c.restore();
}

/** A tram: two (or more) sections that each follow the track, given their front points and headings. */
export function tram(c: CanvasRenderingContext2D, parts: { x: number; y: number; ang: number }[], secLen: number, w: number, k: number, col: string, alpha = 1) {
  for (const p of parts) vehicle(c, p.x, p.y, p.ang, secLen, w, k, col, 'tram', alpha);
}

export function person(c: CanvasRenderingContext2D, x: number, y: number, r: number, col: string, alpha = 1) {
  c.globalAlpha = alpha;
  c.fillStyle = col; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
  c.globalAlpha = 1;
}

export function bike(c: CanvasRenderingContext2D, x: number, y: number, ang: number, k: number, alpha = 1) {
  c.save(); c.globalAlpha = alpha; c.translate(x, y); c.rotate(ang);
  c.strokeStyle = COL.bike; c.lineCap = 'round'; c.lineWidth = Math.max(1.6, 0.55 * k);
  c.beginPath(); c.moveTo(-1.8 * k, 0); c.lineTo(0, 0); c.stroke();
  c.fillStyle = '#145c33'; c.beginPath(); c.arc(-0.9 * k, 0, Math.max(1.4, 0.38 * k), 0, Math.PI * 2); c.fill();
  c.restore();
}

/** A painted parking bay; occupied bays get a parked car. */
export function bay(c: CanvasRenderingContext2D, x: number, y: number, ang: number, len: number, w: number, k: number, occ: boolean, pulse = 0, pulseCol = COL.free) {
  c.save(); c.translate(x, y); c.rotate(ang);
  const L = len * k, Wd = w * k;
  c.fillStyle = occ ? 'rgba(120,126,136,.16)' : 'rgba(30,144,102,.22)';
  c.fillRect(-L / 2, -Wd / 2, L, Wd);
  c.strokeStyle = 'rgba(255,255,255,.95)'; c.lineWidth = Math.max(1, 0.18 * k);
  c.beginPath(); c.moveTo(-L / 2, -Wd / 2); c.lineTo(-L / 2, Wd / 2); c.moveTo(L / 2, -Wd / 2); c.lineTo(L / 2, Wd / 2); c.stroke();
  if (!occ) { c.strokeStyle = COL.free; c.lineWidth = Math.max(1, 0.22 * k); c.strokeRect(-L / 2 + 0.3 * k, -Wd / 2 + 0.3 * k, L - 0.6 * k, Wd - 0.6 * k); }
  c.restore();
  if (occ) vehicle(c, x + Math.cos(ang) * (len / 2 - 0.5) * k, y + Math.sin(ang) * (len / 2 - 0.5) * k, ang, len - 1, w - 0.3, k, COL.parked);
  if (pulse > 0) {
    c.strokeStyle = pulseCol; c.globalAlpha = pulse; c.lineWidth = Math.max(1.5, 0.4 * k);
    c.beginPath(); c.arc(x, y, (len * 0.6 + (1 - pulse) * 4) * k, 0, Math.PI * 2); c.stroke(); c.globalAlpha = 1;
  }
}

/** Stairs down to the garage. */
export function stairs(c: CanvasRenderingContext2D, x: number, y: number, s: number, hot = false) {
  c.fillStyle = hot ? '#111214' : COL.garage; rrect(c, x - s, y - s, 2 * s, 2 * s, s * 0.35); c.fill();
  c.strokeStyle = '#fff'; c.lineWidth = Math.max(1, s * 0.18); c.beginPath();
  c.moveTo(x - s * 0.6, y + s * 0.5); c.lineTo(x - s * 0.2, y + s * 0.5); c.lineTo(x - s * 0.2, y + s * 0.1); c.lineTo(x + s * 0.2, y + s * 0.1); c.lineTo(x + s * 0.2, y - s * 0.3); c.lineTo(x + s * 0.6, y - s * 0.3);
  c.stroke();
}

/** A legend swatch drawn on its own small canvas. */
export function swatch(draw: (c: CanvasRenderingContext2D, w: number, h: number, k: number) => void, w = 30, h = 16): HTMLCanvasElement {
  const cv = document.createElement('canvas'), dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = w * dpr; cv.height = h * dpr; cv.style.width = `${w}px`; cv.style.height = `${h}px`;
  const c = cv.getContext('2d')!;
  draw(c, w * dpr, h * dpr, 4 * dpr);
  return cv;
}
