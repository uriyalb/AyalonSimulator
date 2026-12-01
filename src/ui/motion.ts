// Motion: the same easing curves as the CSS tokens (--ease-out / --ease-in / --ease-io), a tween helper,
// and the reduced-motion preference.

/** CSS cubic-bezier as a function of t in [0,1] (Newton iterations on x, then y). */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (t: number) => number {
  const bx = (t: number) => 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t * t * (1 - t) + t ** 3;
  const by = (t: number) => 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t * t * (1 - t) + t ** 3;
  const dx = (t: number) => 3 * x1 * (1 - t) ** 2 + 6 * (x2 - x1) * t * (1 - t) + 3 * (1 - x2) * t * t;
  return (x: number) => {
    if (x <= 0) return 0; if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) { const e = bx(t) - x, d = dx(t); if (Math.abs(e) < 1e-5 || Math.abs(d) < 1e-6) break; t -= e / d; }
    return by(Math.max(0, Math.min(1, t)));
  };
}
export const ease = {
  /** arriving: fast start, soft landing */
  out: cubicBezier(0.2, 0, 0, 1),
  /** leaving: gentle start, quick exit */
  in: cubicBezier(0.3, 0, 1, 1),
  /** moving from place to place */
  io: cubicBezier(0.65, 0, 0.35, 1),
};
export const DUR = { fast: 120, ui: 220, cam: 600 };
export const reducedMotion = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Run fn(eased progress) every frame for dur ms. Starting another tween with the same key cancels this one. */
const running = new Map<string, number>();
export function tween(key: string, dur: number, fn: (p: number) => void, curve: (t: number) => number = ease.io): Promise<boolean> {
  const id = (running.get(key) ?? 0) + 1;
  running.set(key, id);
  if (reducedMotion()) dur = 1;
  const t0 = performance.now();
  return new Promise((resolve) => {
    const fr = (t: number) => {
      if (running.get(key) !== id) return resolve(false);
      const x = Math.min(1, (t - t0) / dur);
      fn(curve(x));
      if (x < 1) requestAnimationFrame(fr); else resolve(true);
    };
    requestAnimationFrame(fr);
  });
}
export const wait = (ms: number) => new Promise((r) => setTimeout(r, reducedMotion() ? 0 : ms));
