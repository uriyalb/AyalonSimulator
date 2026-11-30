// Common page frame for a question: back link, title, scenario tabs, map, KPIs, controls, bottom line, method.
import type { Block } from '../model/block';
import { BaseMap, type StripsOf } from '../ui/basemap';

export interface Page {
  root: HTMLElement; map: BaseMap; tabs: HTMLElement; what: HTMLElement; kpi: HTMLElement; controls: HTMLElement;
  bottom: HTMLElement; legend: HTMLElement; method: HTMLElement; extra: HTMLElement; tools: HTMLElement;
}

export function makePage(host: HTMLElement, B: Block, q: { title: string; intro: string }, stripsOf: StripsOf): Page {
  host.innerHTML = `
    <a class="back" href="#">→ כל השאלות</a>
    <h1>${q.title}</h1>
    <p class="lead">${q.intro}</p>
    <div class="tabs" id="tabs"></div>
    <p class="what" id="what"></p>
    <div class="tools" id="tools"></div>
    <div class="mapwrap"><canvas id="map"></canvas></div>
    <div class="legend" id="legend"></div>
    <div class="kpi" id="kpi"></div>
    <section class="panel" id="controls"></section>
    <section class="sum" id="bottom"></section>
    <div id="extra"></div>
    <h2>איך זה מחושב</h2>
    <ul class="note" id="method"></ul>`;
  const $ = (id: string) => host.querySelector<HTMLElement>('#' + id)!;
  const cv = host.querySelector<HTMLCanvasElement>('#map')!;
  const map = new BaseMap(cv, B, stripsOf);
  const fit = () => { const w = cv.parentElement!.clientWidth; cv.style.height = `${Math.round(Math.min(w * 0.78, 640))}px`; map.resize(); };
  fit();
  window.addEventListener('resize', fit);
  return { root: host, map, tabs: $('tabs'), what: $('what'), kpi: $('kpi'), controls: $('controls'), bottom: $('bottom'), legend: $('legend'), method: $('method'), extra: $('extra'), tools: $('tools') };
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

export const fmt = (x: number, d = 0) => x.toLocaleString('he-IL', { maximumFractionDigits: d, minimumFractionDigits: d });
export function delta(v: number, base: number, goodUp: boolean, unit = '', d = 0): string {
  const x = v - base;
  if (Math.abs(x) < (d ? 0.05 : 0.5)) return '<span class="d0">כמו היום</span>';
  const good = goodUp ? x > 0 : x < 0;
  return `<span class="${good ? 'dg' : 'dr'}">${x > 0 ? '+' : '−'}${fmt(Math.abs(x), d)}${unit} לעומת היום</span>`;
}
export function los(l: string) { return `<span class="los los-${l}">${l}</span>`; }

/** requestAnimationFrame loop that stops when the page is replaced. */
export function loop(host: HTMLElement, f: (dt: number, t: number) => void) {
  let last: number | null = null;
  const fr = (t: number) => {
    if (!host.isConnected || host.dataset.alive === '0') return;
    const dt = last === null ? 0 : Math.min(0.1, (t - last) / 1000);
    last = t; f(dt, t / 1000);
    requestAnimationFrame(fr);
  };
  requestAnimationFrame(fr);
}
