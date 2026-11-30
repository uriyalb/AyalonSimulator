// Cross-section editor (SVG). Strips are edited in the link's a->b orientation; the total
// right-of-way width stays fixed: widening one strip takes the width from the nearest sidewalk.
import type { Strip, StripType, Dir } from '../engine/types';
import { COLORS } from './render';

export const TYPE_NAMES: Record<StripType, string> = {
  sidewalk: 'מדרכה', lane: 'נתיב רכב', busLane: 'נתיב תח"צ', bikeLane: 'שביל אופניים', parking: 'חניה',
  loading: 'פריקה וטעינה', median: 'שדרה / אי', planting: 'גינון ועצים', plaza: 'רחבה להולכי רגל',
};
const TRAFFIC: StripType[] = ['lane', 'busLane', 'bikeLane'];
const MIN: Partial<Record<StripType, number>> = { lane: 2.6, busLane: 3.0, bikeLane: 1.2, sidewalk: 1.0, parking: 1.8, loading: 1.8 };

export function compass(b: number): string {
  const names = ['צפון', 'צפון-מזרח', 'מזרח', 'דרום-מזרח', 'דרום', 'דרום-מערב', 'מערב', 'צפון-מערב'];
  return names[Math.round(((b % 360) + 360) % 360 / 45) % 8];
}

/** Change strip i's width keeping the total: take / give the difference from the nearest other sidewalk-like strip. */
export function setWidth(strips: Strip[], i: number, w: number): Strip[] {
  const out = strips.map((s) => ({ ...s }));
  w = Math.max(MIN[out[i].type] ?? 0.5, Math.round(w * 10) / 10);
  const delta = w - out[i].width;
  if (Math.abs(delta) < 1e-6) return out;
  const order = out.map((_, j) => j).filter((j) => j !== i).sort((a, b) => Math.abs(a - i) - Math.abs(b - i));
  const flex = order.filter((j) => ['sidewalk', 'plaza', 'median', 'planting', 'parking'].includes(out[j].type));
  let need = delta;
  for (const j of flex) {
    const min = MIN[out[j].type] ?? 0.5;
    const can = need > 0 ? out[j].width - min : need; // when shrinking strip i any absorber can grow
    const take = need > 0 ? Math.min(need, Math.max(0, can)) : need;
    out[j].width = Math.round((out[j].width - take) * 10) / 10;
    need -= take;
    if (Math.abs(need) < 1e-6) break;
  }
  out[i].width = Math.round((w - need) * 10) / 10;
  return out;
}

export function addStrip(strips: Strip[], after: number, type: StripType): Strip[] {
  const w = type === 'lane' || type === 'busLane' ? 3.2 : type === 'bikeLane' ? 2.0 : type === 'parking' || type === 'loading' ? 2.0 : 1.5;
  const s: Strip = { type, width: 0.0 };
  if (TRAFFIC.includes(type)) s.dir = type === 'bikeLane' ? 'both' : 'ab';
  const out = strips.map((x) => ({ ...x }));
  out.splice(after + 1, 0, s);
  return setWidth(out, after + 1, w);
}

export function removeStrip(strips: Strip[], i: number): Strip[] {
  const out = strips.map((s) => ({ ...s }));
  const order = out.map((_, j) => j).filter((j) => j !== i).sort((a, b) => Math.abs(a - i) - Math.abs(b - i));
  const j = order.find((x) => ['sidewalk', 'plaza', 'median', 'planting', 'parking'].includes(out[x].type)) ?? order[0];
  if (j !== undefined) out[j].width = Math.round((out[j].width + out[i].width) * 10) / 10;
  out.splice(i, 1);
  return out;
}

export function setDirection(strips: Strip[], mode: 'two' | 'ab' | 'ba' | 'none'): Strip[] {
  let out = strips.map((s) => ({ ...s }));
  const motor = out.filter((s) => s.type === 'lane' || s.type === 'busLane');
  if (mode === 'none') {
    for (const s of out) if (s.type === 'lane' || s.type === 'busLane' || s.type === 'parking' || s.type === 'loading') { s.type = 'plaza'; delete s.dir; }
    return out;
  }
  if (!motor.length) {
    // reopen a closed street: one lane in the middle
    const mid = Math.floor(out.length / 2);
    out = addStrip(out, mid - 1, 'lane');
    if (mode === 'two') out = addStrip(out, mid, 'lane');
  }
  const m2 = out.filter((s) => s.type === 'lane' || s.type === 'busLane');
  if (mode === 'two') {
    if (m2.length === 1) { const i = out.indexOf(m2[0]); out = addStrip(out, i, 'lane'); }
    const m3 = out.filter((s) => s.type === 'lane' || s.type === 'busLane');
    m3.forEach((s, k) => (s.dir = k < m3.length / 2 ? 'ba' : 'ab'));
  } else for (const s of m2) s.dir = mode;
  return out;
}

export interface XsOptions {
  strips: Strip[];
  bearing: number;           // a->b compass bearing
  rowWidth: number;          // GIS estimate (building to building)
  onChange: (s: Strip[]) => void;
}

export function renderXSection(host: HTMLElement, o: XsOptions) {
  let sel = -1;
  const strips = o.strips;
  const total = strips.reduce((s, x) => s + x.width, 0);
  const fwd = compass(o.bearing), back = compass(o.bearing + 180);
  host.innerHTML = '';
  const head = document.createElement('div');
  head.className = 'xs-head';
  head.innerHTML = `<span>חתך הרחוב במבט לכיוון <b>${fwd}</b> (שמאל התמונה = צד שמאל בכיוון הזה)</span><span>רוחב כולל <b>${total.toFixed(1)} מ'</b> · בין הבניינים לפי המפה: כ-${o.rowWidth.toFixed(0)} מ'</span>`;
  host.appendChild(head);
  const W = 640, H = 150, k = W / Math.max(total, 1);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'xs-svg');
  svg.setAttribute('direction', 'ltr');
  let x = 0;
  strips.forEach((s, i) => {
    const g = document.createElementNS(NS, 'g');
    g.setAttribute('class', 'xs-strip' + (i === sel ? ' on' : ''));
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', String(x * k)); r.setAttribute('y', s.type === 'sidewalk' || s.type === 'plaza' || s.type === 'planting' || s.type === 'median' ? '38' : '46');
    r.setAttribute('width', String(Math.max(1, s.width * k - 1))); r.setAttribute('height', s.type === 'sidewalk' || s.type === 'plaza' || s.type === 'planting' || s.type === 'median' ? '72' : '64');
    r.setAttribute('fill', COLORS[s.type]); r.setAttribute('stroke', '#9aa0a8'); r.setAttribute('stroke-width', '1');
    g.appendChild(r);
    const cx = (x + s.width / 2) * k;
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', String(cx)); t.setAttribute('y', '130'); t.setAttribute('text-anchor', 'middle'); t.setAttribute('class', 'xs-w');
    t.textContent = s.width.toFixed(1);
    g.appendChild(t);
    if (s.dir && TRAFFIC.includes(s.type)) {
      const a = document.createElementNS(NS, 'text');
      a.setAttribute('x', String(cx)); a.setAttribute('y', '86'); a.setAttribute('text-anchor', 'middle'); a.setAttribute('class', 'xs-arrow');
      a.textContent = s.dir === 'both' ? '⇅' : s.dir === 'ab' ? '↑' : '↓';
      g.appendChild(a);
    }
    const lbl = document.createElementNS(NS, 'text');
    lbl.setAttribute('x', String(cx)); lbl.setAttribute('y', '28'); lbl.setAttribute('text-anchor', 'middle'); lbl.setAttribute('class', 'xs-lbl');
    lbl.textContent = s.width * k > 34 ? TYPE_NAMES[s.type].split(' ')[0] : '';
    g.appendChild(lbl);
    g.addEventListener('click', () => { sel = i; draw(); });
    svg.appendChild(g);
    x += s.width;
  });
  host.appendChild(svg);
  const legend = document.createElement('div');
  legend.className = 'xs-dir';
  legend.textContent = `↑ נסיעה לכיוון ${fwd}   ↓ נסיעה לכיוון ${back}   ⇅ שני הכיוונים`;
  host.appendChild(legend);
  const ctl = document.createElement('div');
  ctl.className = 'xs-ctl';
  host.appendChild(ctl);

  function draw() {
    [...svg.querySelectorAll('.xs-strip')].forEach((g, i) => g.setAttribute('class', 'xs-strip' + (i === sel ? ' on' : '')));
    ctl.innerHTML = '';
    if (sel < 0) { ctl.innerHTML = '<p class="hint">לחצו על רצועה בחתך כדי לשנות אותה.</p>'; return; }
    const s = strips[sel];
    const typeSel = `<select data-k="type">${(Object.keys(TYPE_NAMES) as StripType[]).map((t) => `<option value="${t}"${t === s.type ? ' selected' : ''}>${TYPE_NAMES[t]}</option>`).join('')}</select>`;
    const dirSel = TRAFFIC.includes(s.type) ? `<select data-k="dir">
      <option value="ab"${s.dir === 'ab' ? ' selected' : ''}>לכיוון ${fwd}</option>
      <option value="ba"${s.dir === 'ba' ? ' selected' : ''}>לכיוון ${back}</option>
      ${s.type === 'bikeLane' ? `<option value="both"${s.dir === 'both' ? ' selected' : ''}>דו-סטרי</option>` : ''}</select>` : '';
    ctl.innerHTML = `<div class="row">${typeSel}${dirSel}
      <span class="w"><button data-a="w-">−</button><input data-k="width" type="number" step="0.1" min="0.5" value="${s.width.toFixed(1)}"> מ'<button data-a="w+">+</button></span></div>
      <div class="row"><button data-a="left">→ הזז שמאלה</button><button data-a="right">הזז ימינה ←</button><button data-a="add">+ הוסף רצועה אחריה</button><button data-a="del" class="danger">מחק</button></div>
      <p class="hint">שינוי רוחב נלקח מהמדרכה, החניה או השדרה הקרובות, כך שהרוחב הכולל נשאר ${total.toFixed(1)} מ'.</p>`;
    ctl.querySelector<HTMLSelectElement>('[data-k=type]')!.onchange = (e) => {
      const t = (e.target as HTMLSelectElement).value as StripType;
      const out = strips.map((x) => ({ ...x }));
      out[sel].type = t;
      if (TRAFFIC.includes(t)) out[sel].dir = out[sel].dir ?? (t === 'bikeLane' ? 'both' : 'ab'); else delete out[sel].dir;
      if (t !== 'bikeLane' && out[sel].dir === 'both') out[sel].dir = 'ab';
      o.onChange(out);
    };
    const ds = ctl.querySelector<HTMLSelectElement>('[data-k=dir]');
    if (ds) ds.onchange = (e) => { const out = strips.map((x) => ({ ...x })); out[sel].dir = (e.target as HTMLSelectElement).value as Dir; o.onChange(out); };
    ctl.querySelector<HTMLInputElement>('[data-k=width]')!.onchange = (e) => o.onChange(setWidth(strips, sel, +(e.target as HTMLInputElement).value));
    ctl.querySelectorAll<HTMLButtonElement>('button[data-a]').forEach((b) => (b.onclick = () => {
      const a = b.dataset.a!;
      if (a === 'w-') o.onChange(setWidth(strips, sel, s.width - 0.1 * (s.width > 2 ? 5 : 1)));
      if (a === 'w+') o.onChange(setWidth(strips, sel, s.width + 0.1 * (s.width >= 2 ? 5 : 1)));
      if (a === 'del') o.onChange(removeStrip(strips, sel));
      if (a === 'add') o.onChange(addStrip(strips, sel, 'sidewalk'));
      if (a === 'left' && sel > 0) { const out = strips.map((x) => ({ ...x })); [out[sel - 1], out[sel]] = [out[sel], out[sel - 1]]; o.onChange(out); }
      if (a === 'right' && sel < strips.length - 1) { const out = strips.map((x) => ({ ...x })); [out[sel + 1], out[sel]] = [out[sel], out[sel + 1]]; o.onChange(out); }
    }));
  }
  draw();
  return { select(i: number) { sel = i; draw(); } };
}
