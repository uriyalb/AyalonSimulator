// Printed-paper grain: Gaussian noise tiles generated once (no image files), used as CSS backgrounds
// over the page and baked into the map's background bitmap.

function noiseTile(size: number, sigma: number, cell = 1): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d')!, img = ctx.createImageData(size, size);
  // Box-Muller Gaussian around mid-grey; cell > 1 makes a coarser "tooth"
  const n = Math.ceil(size / cell), g = new Float32Array(n * n);
  for (let i = 0; i < g.length; i += 2) {
    const u = Math.max(1e-9, Math.random()), v = Math.random(), r = Math.sqrt(-2 * Math.log(u));
    g[i] = r * Math.cos(2 * Math.PI * v); if (i + 1 < g.length) g[i + 1] = r * Math.sin(2 * Math.PI * v);
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const val = Math.max(0, Math.min(255, 128 + sigma * g[Math.floor(y / cell) * n + Math.floor(x / cell)]));
    const k = (y * size + x) * 4;
    img.data[k] = img.data[k + 1] = img.data[k + 2] = val; img.data[k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

let fine: HTMLCanvasElement | null = null, coarse: HTMLCanvasElement | null = null;
export function grainTiles() {
  if (!fine) { fine = noiseTile(256, 34); coarse = noiseTile(256, 22, 3); }
  return { fine: fine!, coarse: coarse! };
}

/** Put the grain on the page (CSS variables used by style.css). */
export function applyPaper() {
  const { fine, coarse } = grainTiles();
  const r = document.documentElement.style;
  r.setProperty('--grain', `url(${fine.toDataURL('image/png')})`);
  r.setProperty('--grain-coarse', `url(${coarse.toDataURL('image/png')})`);
}

/** Multiply the grain over a canvas (the map's cached background), like ink on uncoated paper. */
export function grainCanvas(ctx: CanvasRenderingContext2D, w: number, h: number, strength = 0.09) {
  const { fine, coarse } = grainTiles();
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = strength;
  ctx.fillStyle = ctx.createPattern(fine, 'repeat')!; ctx.fillRect(0, 0, w, h);
  ctx.globalAlpha = strength * 0.5;
  ctx.fillStyle = ctx.createPattern(coarse, 'repeat')!; ctx.fillRect(0, 0, w, h);
  ctx.restore();
}
