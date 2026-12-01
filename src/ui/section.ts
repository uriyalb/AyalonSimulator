// A street's cross-section drawn to scale, building to building, looking along the street (A -> B).
// Drag a strip sideways to move it; drag the handle on a strip's edge to change its width. The sidewalks
// take whatever width is left. Capacity / actual people per hour under each strip.
import type { StreetCfg, StreetSet, Strip, StripKind } from '../model/block';
import { carriage, strips, sidewalk, fits, platformW, LIMITS, FIXED, W } from '../model/block';
import type { StreetFlows } from '../model/assign';
import { C } from './basemap';
import { COL } from './draw';

const NAMES: Record<StripKind, string> = { sidewalk: 'מדרכה', lane: 'רכב', bus: 'נת"צ', bike: 'אופניים', parking: 'חניה', median: 'שדרה', planting: 'עצים', lrt: 'רכבת קלה', platform: 'רציף', ramp: 'רמפה' };
const TRAVEL: StripKind[] = ['lane', 'bus'];
const fmtN = (x: number) => Math.round(x).toLocaleString('he-IL');

/** Is this carriageway order allowed? Returns '' or the reason. */
export function orderProblem(ss: Strip[]): string {
  const pivot = ss.map((x, i) => (x.kind === 'median' || x.kind === 'lrt' ? i : -1)).filter((i) => i >= 0);
  const lo = pivot.length ? Math.min(...pivot) : -1, hi = pivot.length ? Math.max(...pivot) : -1;
  // the median / tracks stay together
  for (let i = lo; i <= hi && lo >= 0; i++) if (!['median', 'lrt', 'bike'].includes(ss[i].kind)) return 'הנתיבים לא יכולים לעבור בתוך השדרה או בין המסילות';
  const backs = ss.map((x, i) => (TRAVEL.includes(x.kind) && x.dir === 'back' ? i : -1)).filter((i) => i >= 0);
  const fwds = ss.map((x, i) => (TRAVEL.includes(x.kind) && x.dir === 'fwd' ? i : -1)).filter((i) => i >= 0);
  if (backs.length && fwds.length && Math.max(...backs) > Math.min(...fwds)) return 'נוסעים בצד ימין: הנתיבים לכל כיוון נשארים בצד שלהם';
  if (lo >= 0 && (backs.some((i) => i > lo) || fwds.some((i) => i < hi))) return 'נוסעים בצד ימין: הנתיבים לכל כיוון נשארים בצד שלהם של השדרה';
  // parking and bike lanes: at the edge of their side (kerb or median), not between two traffic lanes
  const sides: [number, number][] = lo >= 0 ? [[0, lo - 1], [hi + 1, ss.length - 1]] : [[0, ss.length - 1]];
  for (const [a, b] of sides) for (let i = a; i <= b; i++) {
    const k = ss[i].kind;
    if (k !== 'parking' && k !== 'bike') continue;
    const left = ss.slice(a, i).some((x) => TRAVEL.includes(x.kind)), right = ss.slice(i + 1, b + 1).some((x) => TRAVEL.includes(x.kind));
    if (left && right) return k === 'parking' ? 'חניה צריכה להיות ליד המדרכה או ליד השדרה, לא בין נתיבים' : 'שביל אופניים לא יכול לעבור בין שני נתיבי רכב';
  }
  // a bus lane at the edge of its direction (kerbside or median-side)
  for (const d of ['fwd', 'back'] as const) {
    const idx = ss.map((x, i) => (TRAVEL.includes(x.kind) && x.dir === d ? i : -1)).filter((i) => i >= 0);
    const bi = ss.findIndex((x) => x.kind === 'bus' && x.dir === d);
    if (bi >= 0 && idx.length > 2 && bi !== Math.min(...idx) && bi !== Math.max(...idx)) return 'נת"צ יכול להיות ליד המדרכה או ליד השדרה, לא באמצע';
  }
  return '';
}

export interface SectionOpts {
  /** the station's platform shows on this street */
  platform?: boolean;
  /** new carriageway; final = the pointer was released */
  onChange: (layout: Strip[], final: boolean) => void;
}

export function renderSection(el: HTMLElement, c: StreetCfg, s: StreetSet, f: StreetFlows | undefined, o: SectionOpts) {
  const plat = o.platform ? platformW(c, s) : 0;
  const ss = strips(c, s, plat);
  const B = 1.4; // building depth drawn at each side, metres
  const VW = 940, k = VW / (c.row + 2 * B), H = 256, GROUND = 166, ROAD = GROUND + 4;
  const X = (m: number) => (m + B) * k;
  const car = carriage(c, s);
  // index in ss of each carriage strip (ss = sidewalk, [planting], carriage(+platform), [planting], sidewalk)
  const off = 1 + (c.trees?.left ? 1 : 0);
  const carIdx = (j: number) => { let i = off, n = 0; for (; i < ss.length; i++) { if (ss[i].kind === 'platform') continue; if (n === j) return i; n++; } return -1; };
  const xs: number[] = []; let acc = 0;
  for (const st of ss) { xs.push(acc); acc += st.width; }
  const label = (st: Strip, i: number): [number, number] | null => {
    if (!f) return null;
    if (st.kind === 'sidewalk') return [f.walk.cap / 2, f.walk.act / 2];
    // a lane without a bus lane beside it carries the buses too: their seats count in its capacity
    if (st.kind === 'lane' && st.dir && st.dir !== 'both') { const d = f.dir[st.dir], n = Math.max(1, d.lanes), mixed = !d.busLane; return [(d.car.cap + (mixed ? d.bus.cap : 0)) / n, (d.car.act + (mixed ? d.bus.act : 0)) / n]; }
    if (st.kind === 'bus' && st.dir && st.dir !== 'both') { const d = f.dir[st.dir]; return [d.bus.cap, d.bus.act]; }
    if (st.kind === 'bike') return [f.dir.fwd.bike.cap + f.dir.back.bike.cap, f.dir.fwd.bike.act + f.dir.back.bike.act];
    if (st.kind === 'lrt' && st.dir && st.dir !== 'both') return [f.dir[st.dir].lrt.cap, f.dir[st.dir].lrt.act];
    void i; return null;
  };
  const parts: string[] = [], handles: string[] = [];
  // buildings
  for (const [x0, x1] of [[-B, 0], [c.row, c.row + B]]) parts.push(`<rect x="${X(x0)}" y="20" width="${(x1 - x0) * k}" height="${GROUND - 20}" fill="var(--bld)"/><g fill="var(--win)">${[40, 72, 104].map((y) => `<rect x="${X(x0) + 0.3 * k}" y="${y}" width="${(B - 0.6) * k}" height="18" rx="2"/>`).join('')}</g>`);
  ss.forEach((st, i) => {
    const x0 = X(xs[i]), w = st.width * k, cx = x0 + w / 2;
    const raised = st.kind === 'sidewalk' || st.kind === 'planting' || st.kind === 'median' || st.kind === 'platform';
    const top = raised ? GROUND : ROAD;
    const ci = st.kind === 'sidewalk' || st.kind === 'planting' ? -1 : (() => { let n = 0; for (let j = off; j < i; j++) if (ss[j].kind !== 'platform') n++; return n; })();
    const movable = ci >= 0 && !FIXED.includes(st.kind);
    parts.push(`<g class="xs-strip${movable ? ' mv' : ''}" ${ci >= 0 && st.kind !== 'platform' ? `data-ci="${ci}"` : ''}>
      <rect x="${x0}" y="${top}" width="${Math.max(1, w - 0.5)}" height="${H - 66 - top}" fill="${(C as Record<string, string>)[st.kind]}"/>
      ${raised ? `<rect x="${x0}" y="${top}" width="${w}" height="3" fill="rgba(0,0,0,.12)"/>` : ''}
      ${figure(st, cx, top, k, c)}
      ${w > 36 ? labelPill(cx, NAMES[st.kind] + (st.dir && st.dir !== 'both' ? (st.dir === 'fwd' ? ' ↑' : ' ↓') : '')) : ''}
      <rect x="${x0}" y="20" width="${w}" height="${H - 86}" fill="transparent"/></g>`);
    // dimensions
    parts.push(`<line x1="${x0}" x2="${x0}" y1="${H - 62}" y2="${H - 52}" stroke="var(--mute)"/>`);
    if (w > 22) parts.push(`<text x="${cx}" y="${H - 54}" class="xs-w" text-anchor="middle">${st.width.toFixed(1)}</text>`);
    const lb = label(st, i);
    if (lb && w > 30) parts.push(`<text x="${cx}" y="${H - 30}" class="xs-cap" text-anchor="middle">${fmtN(lb[0])}</text><text x="${cx}" y="${H - 12}" class="xs-act" text-anchor="middle">${fmtN(lb[1])}</text>`);
    // width handle on the outer edge of a resizable strip
    // a grip on the outer edge of a resizable strip (shown on hover, always on touch screens)
    if (movable && LIMITS[st.kind]) handles.push(`<g class="xs-h" data-h="${ci}"><title>גררו לשינוי הרוחב</title><rect x="${x0 + w - 10}" y="${ROAD - 44}" width="20" height="64" fill="transparent"/><g class="grip"><rect x="${x0 + w - 6}" y="${ROAD - 34}" width="12" height="34" rx="6" fill="var(--card)" stroke="var(--ink)" stroke-width="1.5"/><path d="M${x0 + w - 1.8} ${ROAD - 25}v16M${x0 + w + 1.8} ${ROAD - 25}v16" stroke="var(--ink)" stroke-width="1.4" stroke-linecap="round"/></g></g>`);
  });
  parts.push(`<line x1="${X(c.row)}" x2="${X(c.row)}" y1="${H - 62}" y2="${H - 52}" stroke="var(--mute)"/><line x1="${X(0)}" x2="${X(c.row)}" y1="${H - 57}" y2="${H - 57}" stroke="var(--mute)"/>`);
  parts.push(...handles);
  el.innerHTML = `<div class="xs-wrap"><svg class="xs-svg big" viewBox="0 0 ${VW} ${H}" direction="ltr">${parts.join('')}<rect class="xs-ghost" x="0" y="20" width="0" height="${H - 86}" hidden/><line class="xs-drop" x1="0" x2="0" y1="18" y2="${H - 64}" hidden/></svg></div>
    <div class="xs-foot"><span class="xs-scale"><i></i>5 מ'</span><span>${c.row.toFixed(1)} מ' בין הבניינים · מדרכה ${Math.max(0, sidewalk(c, s) - plat / 2).toFixed(1)} מ' בכל צד${plat ? ' ליד התחנה' : ''} · ↑ ${c.fwd}, ↓ ${c.back}</span>
    ${f ? '<span class="xs-key"><span class="c">קיבולת</span> / <span class="a">בפועל</span> (אנשים בשעה)</span>' : ''}<span class="xs-msg warn"></span></div>`;
  // the scale bar matches the drawing's real size on screen
  const sv = el.querySelector('svg')!, bar = el.querySelector<HTMLElement>('.xs-scale i')!;
  const sizeBar = () => { const r = sv.getBoundingClientRect(); if (r.width) bar.style.width = `${(5 * k * r.width) / VW}px`; };
  requestAnimationFrame(sizeBar);
  wire(el, c, s, car, k, o, carIdx);
}

/** A strip's name on a small paper pill above the drawing (so crowns and vehicles never cover it). */
function labelPill(cx: number, text: string): string {
  const w = text.length * 6.4 + 14;
  return `<g class="xs-name"><rect x="${cx - w / 2}" y="2" width="${w}" height="18" rx="9" fill="var(--card)"/><text x="${cx}" y="15" class="xs-lbl" text-anchor="middle">${text}</text></g>`;
}

/** A small drawing of what uses the strip, seen along the street. */
function figure(st: Strip, cx: number, top: number, k: number, c: StreetCfg): string {
  const away = st.dir === 'fwd';
  const veh = (w: number, h: number, col: string, win = true) => {
    const x = cx - (w * k) / 2, y = top - h * k;
    return `<rect x="${x}" y="${y}" width="${w * k}" height="${h * k}" rx="${0.35 * k}" fill="${col}"/>
      ${win ? `<rect x="${x + 0.2 * k}" y="${y + 0.25 * k}" width="${(w - 0.4) * k}" height="${0.5 * k}" rx="${0.15 * k}" fill="rgba(200,220,240,.75)"/>` : ''}
      <circle cx="${x + 0.35 * k}" cy="${top - 0.45 * k}" r="${0.14 * k}" fill="${away ? '#d93a2b' : '#ffd34d'}"/><circle cx="${x + (w - 0.35) * k}" cy="${top - 0.45 * k}" r="${0.14 * k}" fill="${away ? '#d93a2b' : '#ffd34d'}"/>`;
  };
  const man = (x: number, col = '#4b5563', h = 1.7) => `<g fill="${col}"><circle cx="${x}" cy="${top - h * k + 0.13 * k}" r="${0.13 * k}"/><rect x="${x - 0.18 * k}" y="${top - h * k + 0.3 * k}" width="${0.36 * k}" height="${(h - 0.3) * k}" rx="${0.12 * k}"/></g>`;
  const tree = (x: number, s = 1) => { const h = Math.min(3 * k * s, 78), r = Math.min(1.5 * k * s, 34); return `<rect x="${x - 0.12 * k}" y="${top - h}" width="${0.24 * k}" height="${h}" fill="#8a6a48"/><circle cx="${x}" cy="${top - h - r * 0.35}" r="${r}" fill="#8fbf74" opacity=".9"/>`; };
  switch (st.kind) {
    case 'lane': return veh(1.8, 1.45, COL.car[2]);
    case 'bus': return veh(2.55, 3.0, COL.bus) + `<text x="${cx}" y="${top - 1.1 * k}" class="xs-in" text-anchor="middle">אוטובוס</text>`;
    case 'parking': return veh(1.8, 1.45, COL.parked);
    case 'lrt': return veh(2.65, 3.4, c.lrt?.color ?? COL.tram) + `<rect x="${cx - 0.9 * k}" y="${top - 0.12 * k}" width="${0.15 * k}" height="${0.12 * k}" fill="#555"/><rect x="${cx + 0.75 * k}" y="${top - 0.12 * k}" width="${0.15 * k}" height="${0.12 * k}" fill="#555"/>`;
    case 'bike': return `<g stroke="${COL.bike}" stroke-width="${0.12 * k}" fill="none"><circle cx="${cx}" cy="${top - 0.35 * k}" r="${0.33 * k}"/></g>` + man(cx, COL.bike, 1.75);
    case 'platform': return man(cx - 0.6 * k, COL.tram) + man(cx + 0.5 * k, '#4b5563') + `<rect x="${cx - (st.width / 2) * k}" y="${top - 2.7 * k}" width="${st.width * k}" height="${0.15 * k}" fill="#7a6a8a"/>`;
    case 'planting': return tree(cx);
    case 'median': return st.width > 3 ? tree(cx, 1.15) : '';
    case 'sidewalk': {
      const n = st.width > 3.5 ? 2 : st.width > 1.6 ? 1 : 0;
      return Array.from({ length: n }, (_, i) => man(cx + (i - (n - 1) / 2) * 1.1 * k, i ? '#8a8d93' : COL.ped)).join('');
    }
    default: return '';
  }
}

function wire(el: HTMLElement, c: StreetCfg, s: StreetSet, car: Strip[], k: number, o: SectionOpts, carIdx: (j: number) => number) {
  const svg = el.querySelector('svg')!, msgEl = el.querySelector<HTMLElement>('.xs-msg')!;
  const toUnits = (clientX: number) => { const r = svg.getBoundingClientRect(); return ((clientX - r.left) / r.width) * svg.viewBox.baseVal.width; };
  const ghost = svg.querySelector<SVGRectElement>('.xs-ghost')!, drop = svg.querySelector<SVGLineElement>('.xs-drop')!;
  let dr: { kind: 'move' | 'size'; j: number; x0: number; w0: number; to?: number } | null = null;
  const edges = () => { const g = svg.querySelectorAll<SVGGElement>('[data-ci]'); return [...g].map((n) => { const r = n.querySelector('rect')!; return { j: +n.dataset.ci!, x: +r.getAttribute('x')!, w: +r.getAttribute('width')! }; }); };
  svg.addEventListener('pointerdown', (e) => {
    const t = e.target as Element;
    const h = t.closest<SVGGElement>('[data-h]');
    if (h) { const j = +h.dataset.h!; dr = { kind: 'size', j, x0: toUnits(e.clientX), w0: car[j].width }; svg.setPointerCapture(e.pointerId); e.preventDefault(); return; }
    const g = t.closest<SVGGElement>('[data-ci]');
    if (!g) return;
    const j = +g.dataset.ci!;
    if (FIXED.includes(car[j].kind)) { msgEl.textContent = car[j].kind === 'median' ? 'השדרה נשארת במקומה' : 'המסילות נשארות במרכז הרחוב'; return; }
    const r = g.querySelector('rect')!;
    dr = { kind: 'move', j, x0: toUnits(e.clientX), w0: +r.getAttribute('x')! };
    ghost.setAttribute('width', r.getAttribute('width')!); ghost.setAttribute('x', String(dr.w0)); ghost.removeAttribute('hidden');
    svg.setPointerCapture(e.pointerId); e.preventDefault();
  });
  svg.addEventListener('pointermove', (e) => {
    if (!dr) return;
    const x = toUnits(e.clientX);
    if (dr.kind === 'size') {
      const lim = LIMITS[car[dr.j].kind]!;
      let w = Math.round((dr.w0 + (x - dr.x0) / k) * 10) / 10;
      w = Math.max(lim[0], Math.min(lim[1], w));
      const next = car.map((st, i) => (i === dr!.j ? { ...st, width: w } : st));
      if (!fits(c, { ...s, layout: next })) { msgEl.textContent = 'המדרכה לא יכולה לרדת מתחת ל-1.5 מ\''; return; }
      if (next[dr.j].width !== car[dr.j].width) { car[dr.j].width = w; msgEl.textContent = ''; o.onChange(car.map((x) => ({ ...x })), false); }
      return;
    }
    ghost.setAttribute('x', String(dr.w0 + x - dr.x0));
    // drop position: before the strip whose middle is right of the pointer
    const es = edges();
    let to = es.length;
    for (const ed of es) if (x < ed.x + ed.w / 2) { to = ed.j; break; }
    dr.to = to;
    const at = to < es.length ? es.find((q) => q.j === to)!.x : es[es.length - 1].x + es[es.length - 1].w;
    drop.setAttribute('x1', String(at)); drop.setAttribute('x2', String(at)); drop.removeAttribute('hidden');
    const order = moved(car, dr.j, to), bad = orderProblem(order);
    drop.setAttribute('stroke', bad ? '#d93a2b' : '#1f5fbf');
    msgEl.textContent = bad;
  });
  const end = () => {
    if (!dr) return;
    const d = dr; dr = null;
    ghost.setAttribute('hidden', ''); drop.setAttribute('hidden', '');
    if (d.kind === 'size') { o.onChange(car.map((x) => ({ ...x })), true); return; }
    if (d.to === undefined) return;
    const order = moved(car, d.j, d.to), bad = orderProblem(order);
    if (bad) { msgEl.textContent = bad; return; }
    msgEl.textContent = '';
    o.onChange(order, true);
  };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  void carIdx; void W;
}
function moved(car: Strip[], from: number, to: number): Strip[] {
  const out = car.map((x) => ({ ...x }));
  const [x] = out.splice(from, 1);
  out.splice(to > from ? to - 1 : to, 0, x);
  return out;
}
