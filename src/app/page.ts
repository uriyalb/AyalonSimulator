// Common frame for a question: title, scenario tabs, a toolbar (the question's tools on one side,
// playback speed and the clock on the other), one line that says what a click does now, the map with
// hover tooltips, a legend drawn with the map's own symbols, live counters, the model's numbers.
import type { Block } from '../model/block';
import { BaseMap, type StripsOf } from '../ui/basemap';
import { LivePanel, type Series } from '../ui/livepanel';
import { swatch } from '../ui/draw';

export interface Hover { html: string; cursor?: string }
export interface Page {
  root: HTMLElement; map: BaseMap; tabs: HTMLElement; what: HTMLElement; kpi: HTMLElement; below: HTMLElement;
  tools: HTMLElement; ctx: HTMLElement; legend: HTMLElement; pop: HTMLElement; method: HTMLElement; wrap: HTMLElement;
  liveEl: HTMLElement;
  /** playback: simulated seconds since 08:00, speed factor, paused */
  sim: { t: number; speed: number; paused: boolean };
  /** what the pointer is over (set by each question) */
  hover: ((w: [number, number], px: number, py: number) => Hover | null) | null;
  /** set while a drag is in progress so the tooltip stays out of the way */
  dragging: boolean;
}

const SPEEDS = [1, 2, 4, 8, 16];

export function makePage(host: HTMLElement, B: Block, q: { title: string; intro: string }, stripsOf: StripsOf): Page {
  host.classList.add('enter');
  host.innerHTML = `
    <a class="back" href="#">→ כל השאלות</a>
    <h1>${q.title}</h1>
    <p class="lead">${q.intro}</p>
    <div class="tabs" id="tabs"></div>
    <p class="what" id="what"></p>
    <section class="mapcard">
      <div class="mapbar"><div class="mb-tools" id="tools"></div><div class="mb-play" id="play"></div></div>
      <p class="ctx" id="ctx"></p>
      <div class="mapwrap" id="wrap">
        <canvas id="map"></canvas>
        <div class="tip" id="tip" hidden></div>
        <div class="pop" id="pop" hidden></div>
      </div>
      <div class="legend2" id="legend"></div>
    </section>
    <div id="live"></div>
    <div class="kpi" id="kpi"></div>
    <div id="below"></div>
    <details class="method"><summary>איך זה מחושב</summary><ul class="note" id="method"></ul></details>`;
  const $ = (id: string) => host.querySelector<HTMLElement>('#' + id)!;
  const cv = host.querySelector<HTMLCanvasElement>('#map')!;
  const map = new BaseMap(cv, B, stripsOf);
  // zoom to the block and its streets (the arms beyond only lead in)
  const focusPts = B.segs.filter((s) => s.street !== 'arm').flatMap((s) => s.poly.pts);
  // phones get a tall map (62% of the screen); wider screens a 5:4 map up to 660 px
  const fit = () => { if (!cv.isConnected) return; const w = cv.parentElement!.clientWidth; const h = w < 720 ? Math.max(w * 0.9, window.innerHeight * 0.62) : Math.min(w * 0.8, 660); cv.style.height = `${Math.round(h)}px`; map.focus(focusPts, 22); };
  fit();
  window.addEventListener('resize', fit);
  const page: Page = {
    root: host, map, tabs: $('tabs'), what: $('what'), kpi: $('kpi'), below: $('below'), tools: $('tools'), ctx: $('ctx'), legend: $('legend'),
    pop: $('pop'), method: $('method'), wrap: $('wrap'), liveEl: $('live'), sim: { t: 0, speed: 2, paused: false }, hover: null, dragging: false,
  };
  playback(page, $('play'));
  // hover tooltip
  const tip = $('tip');
  cv.addEventListener('pointermove', (e) => {
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    const h = !page.dragging && page.hover ? page.hover(map.toWorld(px, py), px, py) : null;
    cv.style.cursor = page.dragging ? 'grabbing' : h?.cursor ?? 'default';
    if (!h || e.pointerType === 'touch') { tip.hidden = true; return; }
    tip.innerHTML = h.html; tip.hidden = false;
    const W = page.wrap.clientWidth, w = tip.offsetWidth;
    tip.style.left = `${Math.max(4, Math.min(W - w - 4, px + 14))}px`; tip.style.top = `${Math.max(4, py - tip.offsetHeight - 10)}px`;
  });
  cv.addEventListener('pointerleave', (e) => { if (e.pointerType !== 'touch') tip.hidden = true; });
  // touch has no hover: a tap that does not drag shows the same explanation for a few seconds
  let down: { x: number; y: number } | null = null, tipTimer = 0;
  cv.addEventListener('pointerdown', (e) => { tip.hidden = true; down = { x: e.clientX, y: e.clientY }; });
  cv.addEventListener('pointerup', (e) => {
    if (e.pointerType !== 'touch' || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 8 || !page.hover) return;
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    setTimeout(() => {
      const h = page.hover?.(map.toWorld(px, py), px, py);
      if (!h) return;
      tip.innerHTML = h.html; tip.hidden = false;
      const W = page.wrap.clientWidth, w = tip.offsetWidth;
      tip.style.left = `${Math.max(4, Math.min(W - w - 4, px - w / 2))}px`; tip.style.top = `${Math.max(4, py - tip.offsetHeight - 16)}px`;
      clearTimeout(tipTimer); tipTimer = window.setTimeout(() => { tip.hidden = true; }, 2800);
    }, 30);
  });
  return page;
}

function playback(p: Page, el: HTMLElement) {
  const render = () => {
    el.innerHTML = `<button class="pp" title="${p.sim.paused ? 'המשך' : 'עצירה'}" aria-label="${p.sim.paused ? 'המשך' : 'עצירה'}">${p.sim.paused ? '▶' : '❚❚'}</button>
      <span class="segc spd" title="מהירות האנימציה">${SPEEDS.map((s) => `<button data-s="${s}" class="${s === p.sim.speed ? 'on' : ''}">×${s}</button>`).join('')}</span>
      <span class="clock" title="שעה במודל (שעת שיא)" data-clock>08:00</span>`;
    el.querySelector<HTMLButtonElement>('.pp')!.onclick = () => { p.sim.paused = !p.sim.paused; render(); };
    el.querySelectorAll<HTMLButtonElement>('[data-s]').forEach((b) => (b.onclick = () => { p.sim.speed = +b.dataset.s!; p.sim.paused = false; render(); }));
  };
  render();
}
export function clockText(t: number) {
  const m = Math.floor(t / 60) % (24 * 60), h = 8 + Math.floor(m / 60);
  return `${String(h % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** Animation loop that stops when the page is replaced. step(dt) runs in sub-steps of at most 0.05
 * simulated seconds (so ×16 stays smooth and stable), draw() once per frame. */
export function animate(p: Page, step: (dt: number) => void, draw: () => void) {
  let last: number | null = null, shown = '';
  const clock = () => p.root.querySelector<HTMLElement>('[data-clock]');
  const fr = (t: number) => {
    if (!p.root.isConnected) return;
    const real = last === null ? 0 : Math.min(0.1, (t - last) / 1000);
    last = t;
    if (!p.sim.paused) {
      const total = real * p.sim.speed, n = Math.min(200, Math.ceil(total / 0.05));
      for (let i = 0; i < n; i++) step(total / n);
      p.sim.t += total;
    }
    draw();
    const c = clockText(p.sim.t);
    if (c !== shown) { const el = clock(); if (el) { el.textContent = c; shown = c; } }
    requestAnimationFrame(fr);
  };
  requestAnimationFrame(fr);
}

/** Legend under the map: each item is drawn with the map's own drawing routine. */
export interface LegendItem { label: string; draw: (c: CanvasRenderingContext2D, w: number, h: number, k: number) => void; hint?: string }
export function legend(p: Page, items: LegendItem[]) {
  p.legend.innerHTML = '';
  for (const it of items) {
    const s = document.createElement('span');
    s.className = 'lg';
    if (it.hint) s.title = it.hint;
    s.appendChild(swatch(it.draw));
    s.appendChild(document.createTextNode(it.label));
    p.legend.appendChild(s);
  }
}
/** A strip colour as a legend swatch. */
export const stripSwatch = (col: string, stroke = 'rgba(0,0,0,.12)') => (c: CanvasRenderingContext2D, w: number, h: number) => {
  c.fillStyle = col; c.fillRect(2, h * 0.25, w - 4, h * 0.5); c.strokeStyle = stroke; c.strokeRect(2, h * 0.25, w - 4, h * 0.5);
};

export function live(p: Page, series: Series[], note = ''): LivePanel { return new LivePanel(p.liveEl, series, 'על המפה עכשיו', note); }

/** Open the floating panel next to a point on the map (a bottom sheet on phones). */
export function openPop(p: Page, px: number, py: number, html: string) {
  const pop = p.pop;
  pop.innerHTML = `<button class="x" aria-label="סגור">×</button>${html}`;
  pop.hidden = false;
  const W = p.wrap.clientWidth;
  if (W < 640) { pop.classList.add('sheet'); pop.style.left = ''; pop.style.top = ''; }
  else {
    pop.classList.remove('sheet');
    const w = pop.offsetWidth, h = pop.offsetHeight, H = p.wrap.clientHeight;
    let x = px + 18, y = py - h / 2;
    if (x + w > W - 8) x = px - w - 18;
    x = Math.max(8, Math.min(W - w - 8, x)); y = Math.max(8, Math.min(H - h - 8, y));
    pop.style.left = `${x}px`; pop.style.top = `${y}px`;
  }
  pop.querySelector<HTMLButtonElement>('.x')!.onclick = () => closePop(p);
}
export function closePop(p: Page) { p.pop.hidden = true; p.pop.innerHTML = ''; }

export function tabs(el: HTMLElement, items: { id: string; name: string }[], cur: string, on: (id: string) => void) {
  el.innerHTML = '';
  for (const it of items) {
    const b = document.createElement('button');
    b.textContent = it.name; b.className = it.id === cur ? 'on' : '';
    b.onclick = () => on(it.id);
    el.appendChild(b);
  }
}
/** Segmented control for a question's tools (icon + label). */
export function modeSwitch(el: HTMLElement, items: { id: string; label: string; icon?: string }[], cur: string, on: (id: string) => void) {
  el.innerHTML = `<span class="segc modes">${items.map((it) => `<button data-m="${it.id}" class="${it.id === cur ? 'on' : ''}">${it.icon ? `<span class="ic">${it.icon}</span>` : ''}${it.label}</button>`).join('')}</span>`;
  el.querySelectorAll<HTMLButtonElement>('[data-m]').forEach((b) => (b.onclick = () => on(b.dataset.m!)));
}

export const fmt = (x: number, d = 0) => x.toLocaleString('he-IL', { maximumFractionDigits: d, minimumFractionDigits: d });
/** A change from today as a small chip (▲/▼ by direction, green/red by whether it is better); nothing when equal. */
export function delta(v: number, base: number, goodUp: boolean, unit = '', d = 0): string {
  const x = v - base;
  if (Math.abs(x) < (d ? 0.05 : 0.5) || Math.abs(x) < Math.abs(base) * 0.005) return '';
  const good = goodUp ? x > 0 : x < 0;
  return `<span class="dchip ${good ? 'dg' : 'dr'}">${x > 0 ? '▲' : '▼'} ${fmt(Math.abs(x), d)}${unit} לעומת היום</span>`;
}
export function los(l: string) { return `<span class="los los-${l}">${l}</span>`; }
