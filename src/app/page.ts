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
  tools: HTMLElement; ctx: HTMLElement; legend: HTMLElement; method: HTMLElement; wrap: HTMLElement;
  /** the inspector's editor body (what openPop fills); hidden when nothing is selected */
  pop: HTMLElement;
  /** the inspector, and its content when nothing is selected */
  insp: HTMLElement; empty: HTMLElement; side: HTMLElement;
  liveEl: HTMLElement;
  /** playback: simulated seconds since 08:00, speed factor, paused */
  sim: { t: number; speed: number; paused: boolean };
  /** what the pointer is over (set by each question) */
  hover: ((w: [number, number], px: number, py: number) => Hover | null) | null;
  /** set while a drag is in progress so the tooltip stays out of the way */
  dragging: boolean;
}

const SPEEDS = [1, 2, 4, 8, 16];

export function makePage(host: HTMLElement, B: Block, q: { title: string; intro: string; doThis?: string }, stripsOf: StripsOf): Page {
  host.classList.add('enter', 'qpage');
  host.innerHTML = `
    <header class="qhead">
      <a class="back" href="#">→ כל השאלות</a>
      <h1>${q.title}</h1>
      ${q.doThis ? `<p class="dothis">${q.doThis}</p>` : `<p class="lead">${q.intro}</p>`}
      <div class="tabs" id="tabs" role="tablist" aria-label="תרחישים"></div>
      <p class="what" id="what"></p>
    </header>
    <div class="qgrid">
      <section class="mapcard">
        <div class="mapbar"><div class="mb-tools" id="tools"></div><div class="mb-play" id="play"></div></div>
        <p class="ctx" id="ctx" aria-live="polite"></p>
        <div class="mapwrap" id="wrap">
          <canvas id="map" aria-label="מפת הבלוק" role="img"></canvas>
          <div class="tip" id="tip" hidden></div>
          <div class="zoom" role="group" aria-label="זום"><button data-z="in" aria-label="התקרבות">+</button><button data-z="out" aria-label="התרחקות">−</button><button data-z="fit" aria-label="כל הבלוק" title="כל הבלוק">⤢</button></div>
          <div class="zhint" id="zhint" hidden>כדי להתקרב: Ctrl + גלגלת, או שתי אצבעות</div>
        </div>
        <div class="legend2" id="legend"></div>
      </section>
      <aside class="side" id="side">
        <div class="kpi" id="kpi" aria-live="polite"></div>
        <section class="insp" id="insp" aria-label="עריכה">
          <div class="insp-empty" id="empty"></div>
          <div class="insp-body" id="pop" hidden></div>
        </section>
        <div id="live"></div>
      </aside>
    </div>
    <div id="below"></div>
    <details class="method"><summary>איך זה מחושב</summary>${q.doThis ? `<p class="lead">${q.intro}</p>` : ''}<ul class="note" id="method"></ul></details>`;
  const $ = (id: string) => host.querySelector<HTMLElement>('#' + id)!;
  const cv = host.querySelector<HTMLCanvasElement>('#map')!;
  const map = new BaseMap(cv, B, stripsOf);
  // zoom to the block and its streets (the arms beyond only lead in)
  const focusPts = B.segs.filter((s) => s.street !== 'arm').flatMap((s) => s.poly.pts);
  // phones get a tall map (62% of the screen); wider screens fill the screen's height beside the side panel
  const fit = () => {
    if (!cv.isConnected) return;
    const w = cv.parentElement!.clientWidth, vh = window.innerHeight;
    const h = window.innerWidth < 720 ? Math.max(w * 0.9, vh * 0.62) : Math.max(420, Math.min(w * 0.85, vh - 150, 760));
    cv.style.height = `${Math.round(h)}px`; map.focus(focusPts, 22);
  };
  fit();
  window.addEventListener('resize', fit);
  const page: Page = {
    root: host, map, tabs: $('tabs'), what: $('what'), kpi: $('kpi'), below: $('below'), tools: $('tools'), ctx: $('ctx'), legend: $('legend'),
    pop: $('pop'), insp: $('insp'), empty: $('empty'), side: $('side'),
    method: $('method'), wrap: $('wrap'), liveEl: $('live'), sim: { t: 0, speed: 2, paused: false }, hover: null, dragging: false,
  };
  setEmpty(page, '<p class="insp-hint">לחצו על משהו במפה כדי לשנות אותו.</p>');
  playback(page, $('play'));
  zoomPan(page, cv, $('zhint'));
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

/** Zoom and pan: Ctrl/⌘ + wheel or a trackpad pinch, two-finger pinch on touch, drag on the map to pan
 * (tools that drag set page.dragging first and win), and +/−/fit buttons. A plain wheel scrolls the page. */
function zoomPan(p: Page, cv: HTMLCanvasElement, hint: HTMLElement) {
  const m = p.map;
  let hintT = 0;
  cv.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) { hint.hidden = false; clearTimeout(hintT); hintT = window.setTimeout(() => (hint.hidden = true), 1400); return; }
    e.preventDefault();
    const r = cv.getBoundingClientRect();
    m.zoomAt(Math.exp(-e.deltaY * 0.0025), e.clientX - r.left, e.clientY - r.top);
  }, { passive: false });
  p.wrap.querySelectorAll<HTMLButtonElement>('[data-z]').forEach((b) => (b.onclick = () => {
    const z = b.dataset.z;
    if (z === 'fit') { m.fitView(); return; }
    m.zoomAt(z === 'in' ? 1.6 : 1 / 1.6, cv.clientWidth / 2, cv.clientHeight / 2);
  }));
  const pts = new Map<number, { x: number; y: number }>();
  let panning = false, moved = 0, pinch: { d: number } | null = null;
  cv.addEventListener('pointerdown', (e) => { pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; panning = false; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) }; } });
  cv.addEventListener('pointermove', (e) => {
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pts.set(e.pointerId, cur);
    if (pts.size === 2 && pinch) {
      const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y), r = cv.getBoundingClientRect();
      m.zoomAt(d / Math.max(1, pinch.d), (a.x + b.x) / 2 - r.left, (a.y + b.y) / 2 - r.top);
      pinch.d = d; p.dragging = true; return;
    }
    if (p.dragging && !panning) return; // a tool is dragging
    moved += Math.hypot(cur.x - prev.x, cur.y - prev.y);
    if (!panning && moved > 6 && m.zoom > 1.001) panning = true;
    if (panning) { m.panBy(cur.x - prev.x, cur.y - prev.y); cv.style.cursor = 'grabbing'; }
  });
  const end = (e: PointerEvent) => {
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (panning) {
      panning = false;
      // the click that ends a pan is not a click on the map
      window.addEventListener('click', (ev) => { ev.stopPropagation(); ev.preventDefault(); }, { capture: true, once: true });
    }
    if (!pts.size) p.dragging = false;
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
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

/** Show an editor in the inspector (the side panel on wide screens, a bottom sheet on phones).
 * px/py are kept for callers that used to open a floating panel at a point; they are no longer needed. */
export function openPop(p: Page, _px: number, _py: number, html: string) {
  const body = p.pop;
  body.innerHTML = `<div class="insp-bar"><span class="grab" aria-hidden="true"></span><button class="x" aria-label="סגירה">×</button></div>${html}`;
  body.hidden = false;
  p.insp.classList.add('open');
  body.querySelector<HTMLButtonElement>('.x')!.onclick = () => closePop(p);
  // a single-column layout: bring the editor into view (phones get the sheet instead)
  if (window.innerWidth >= 720 && window.innerWidth < 1100) p.insp.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  sheetDrag(p);
}
export function closePop(p: Page) { p.pop.hidden = true; p.pop.innerHTML = ''; p.insp.classList.remove('open'); }
/** What the inspector shows when nothing is selected (e.g. a list of the streets to pick from). */
export function setEmpty(p: Page, html: string, wire?: (el: HTMLElement) => void) { p.empty.innerHTML = html; wire?.(p.empty); }
/** Phones: drag the sheet's bar down to close it. */
function sheetDrag(p: Page) {
  const bar = p.pop.querySelector<HTMLElement>('.insp-bar');
  if (!bar || window.innerWidth >= 720) return;
  let y0: number | null = null;
  bar.onpointerdown = (e) => { y0 = e.clientY; bar.setPointerCapture(e.pointerId); };
  bar.onpointermove = (e) => { if (y0 !== null) p.insp.style.transform = `translateY(${Math.max(0, e.clientY - y0)}px)`; };
  bar.onpointerup = (e) => { const dy = y0 === null ? 0 : e.clientY - y0; y0 = null; p.insp.style.transform = ''; if (dy > 70) closePop(p); };
}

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
