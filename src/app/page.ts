// Common frame for a question: title, scenario tabs, the map with its on-map controls, a few numbers.
import type { Block } from '../model/block';
import { BaseMap, type StripsOf } from '../ui/basemap';

export interface Page {
  root: HTMLElement; map: BaseMap; tabs: HTMLElement; what: HTMLElement; kpi: HTMLElement; below: HTMLElement;
  tools: HTMLElement; legend: HTMLElement; pop: HTMLElement; method: HTMLElement; wrap: HTMLElement;
}

export function makePage(host: HTMLElement, B: Block, q: { title: string; intro: string }, stripsOf: StripsOf): Page {
  host.innerHTML = `
    <a class="back" href="#">→ כל השאלות</a>
    <h1>${q.title}</h1>
    <p class="lead">${q.intro}</p>
    <div class="tabs" id="tabs"></div>
    <p class="what" id="what"></p>
    <div class="mapwrap" id="wrap">
      <canvas id="map"></canvas>
      <div class="ov-tools" id="tools"></div>
      <div class="ov-legend" id="legend"></div>
      <div class="pop" id="pop" hidden></div>
    </div>
    <div class="kpi" id="kpi"></div>
    <div id="below"></div>
    <details class="method"><summary>איך זה מחושב</summary><ul class="note" id="method"></ul></details>`;
  const $ = (id: string) => host.querySelector<HTMLElement>('#' + id)!;
  const cv = host.querySelector<HTMLCanvasElement>('#map')!;
  const map = new BaseMap(cv, B, stripsOf);
  const fit = () => { if (!cv.isConnected) return; const w = cv.parentElement!.clientWidth; cv.style.height = `${Math.round(Math.min(w * 0.8, 660))}px`; map.resize(); };
  fit();
  window.addEventListener('resize', fit);
  return { root: host, map, tabs: $('tabs'), what: $('what'), kpi: $('kpi'), below: $('below'), tools: $('tools'), legend: $('legend'), pop: $('pop'), method: $('method'), wrap: $('wrap') };
}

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

export const fmt = (x: number, d = 0) => x.toLocaleString('he-IL', { maximumFractionDigits: d, minimumFractionDigits: d });
export function delta(v: number, base: number, goodUp: boolean, unit = '', d = 0): string {
  const x = v - base;
  if (Math.abs(x) < (d ? 0.05 : 0.5) || Math.abs(x) < Math.abs(base) * 0.005) return '<span class="d0">כמו היום</span>';
  const good = goodUp ? x > 0 : x < 0;
  return `<span class="${good ? 'dg' : 'dr'}">${x > 0 ? '+' : '−'}${fmt(Math.abs(x), d)}${unit} לעומת היום</span>`;
}
export function los(l: string) { return `<span class="los los-${l}">${l}</span>`; }

/** requestAnimationFrame loop that stops when the page is replaced. */
export function loop(host: HTMLElement, f: (dt: number, t: number) => void) {
  let last: number | null = null;
  const fr = (t: number) => {
    if (!host.isConnected) return;
    const dt = last === null ? 0 : Math.min(0.1, (t - last) / 1000);
    last = t; f(dt, t / 1000);
    requestAnimationFrame(fr);
  };
  requestAnimationFrame(fr);
}
