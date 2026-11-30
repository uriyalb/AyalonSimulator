// Question 2: directions on Hissin and Lev Avraham, and where the parking goes along the kerb.
import { mkPoly, offset, reverse, at, distToPoly, type Pt, type Poly } from '../engine/geom';
import type { Block, Seg } from '../model/block';
import { stripsFor, treeDots } from '../model/block';
import { assign } from '../model/assign';
import {
  parking, points, pointName, todayModes, parkingSides, segsOf, pointOfSeg, defaultPaint, fitPaint, modeStrips, kerbOffset, specFor,
  type Mode, type PointId, type ParkingResult, type Paint, type Side,
} from '../model/parking';
import { makePage, tabs, fmt, delta, loop } from '../app/page';
import { Life } from '../ui/life';
import { rand } from '../ui/particles';
import { C } from '../ui/basemap';

interface Q { title: string; intro: string; scenarios: { id: string; name: string; desc: string; modes: Record<PointId, Mode> }[] }
const ARROW: Record<Mode, string> = { fwd: '→', back: '←', two: '⇄', none: '✕' };
const END = 6, SPOT = 5.5;

export function mountParking(host: HTMLElement, B: Block) {
  const q = (B.cfg as unknown as { questions: { parking: Q } }).questions.parking;
  const trees = treeDots(B.raw);
  const TODAY = B.today, TODAY_MODES = todayModes(B), POINTS = points(B);
  let modes: Record<PointId, Mode> = { ...TODAY_MODES }, paint: Paint = defaultPaint(B, modes), scen = 'today', occ = 0.95;
  let tool: 'dir' | 'paint' = 'dir';
  const stripsOf = (seg: Seg) => { const p = pointOfSeg(B, seg); return p ? modeStrips(B, seg, modes[p], paint) : stripsFor(B, TODAY, seg); };
  const page = makePage(host, B, q, stripsOf);
  const life = new Life(B, stripsOf);
  life.carScale = 0.6;
  let base: ParkingResult, res: ParkingResult;
  let msg = '';

  const apply = (id: string) => { scen = id; modes = { ...TODAY_MODES, ...(q.scenarios.find((s) => s.id === id)?.modes ?? {}) }; paint = defaultPaint(B, modes); recompute(); };
  function recompute() {
    paint = fitPaint(B, modes, paint);
    base = parking(B, TODAY_MODES, occ, defaultPaint(B, TODAY_MODES), trees);
    res = parking(B, modes, occ, paint, trees);
    life.setResult(assign(B, TODAY, specFor(B, modes)));
    page.map.invalidate();
    tabs(page.tabs, [...q.scenarios, ...(scen === 'mine' ? [{ id: 'mine', name: 'שלי' }] : [])], scen, apply);
    page.what.textContent = q.scenarios.find((s) => s.id === scen)?.desc ?? 'הכיוונים והחניות שקבעתם.';
    renderKpi(); renderTools(); renderChips(); buildSpaces();
  }
  const changed = () => { scen = 'mine'; recompute(); };

  function renderKpi() {
    page.kpi.innerHTML = `
      <div class="good"><b>${fmt(res.spots)}</b>חניות ברחובות הפנימיים<small>${delta(res.spots, base.spots, true)}</small></div>
      <div><b>${fmt(res.cruise)} מ'</b>נסיעה ממוצעת עד שמוצאים חניה<small>כ-${fmt(res.cruiseTime / 60, 1)} דקות. ${delta(res.cruise, base.cruise, false, ' מ\'')}</small></div>
      <div class="${res.through > base.through * 1.2 + 10 ? 'bad' : ''}"><b>${fmt(res.through)}</b>מכוניות בשעה שמקצרות דרך הרחובות הפנימיים<small>${delta(res.through, base.through, false)}</small></div>
      <div class="${res.singleEntry ? 'bad' : ''}"><b>${res.singleEntry}</b>קטעים שנכנסים אליהם רק מכניסה אחת<small>מתוך ${B.cfg.arms.filter((a) => a.dir !== 'out').length} כניסות לאזור</small></div>`;
  }
  function renderTools() {
    page.tools.innerHTML = `<span class="segc"><button data-t="dir" class="${tool === 'dir' ? 'on' : ''}">כיוון</button><button data-t="paint" class="${tool === 'paint' ? 'on' : ''}">חניה</button></span>
      <span class="hint-chip">${tool === 'dir' ? 'לחצו על עיגול בקטע כדי להחליף כיוון' : 'גררו לאורך שפת המדרכה כדי להוסיף או למחוק חניה'}</span>
      <label class="mini">תפוסה <input type="range" id="occ" min="0.85" max="0.99" step="0.01" value="${occ}"><b id="occv">${Math.round(occ * 100)}%</b></label>
      ${msg ? `<span class="hint-chip warn">${msg}</span>` : ''}`;
    page.tools.querySelectorAll<HTMLButtonElement>('[data-t]').forEach((b) => (b.onclick = () => { tool = b.dataset.t as 'dir'; msg = ''; renderTools(); }));
    const o = page.tools.querySelector<HTMLInputElement>('#occ')!;
    o.oninput = () => { page.tools.querySelector('#occv')!.textContent = `${Math.round(+o.value * 100)}%`; };
    o.onchange = () => { occ = +o.value; recompute(); };
  }
  function renderChips() {
    page.below.innerHTML = `<div class="chips">${res.perPoint.map((x, i) => `<span class="chip"><span class="badge">${i + 1}</span>${pointName(B, x.id)} · ${ARROW[modes[x.id]]} · ${x.spots} חניות${x.spots ? ` · ${x.reach === B.cfg.arms.filter((a) => a.dir !== 'out').length ? 'מכל הכניסות' : `מ-${x.reach} כניסות`}` : ''}</span>`).join('')}</div>`;
  }

  // ---------- map interaction ----------
  const mid = (id: PointId): Pt => { const segs = segsOf(B, id); const seg = segs.length > 1 ? segs[0] : segs[0]; const q2 = at(seg.poly, segs.length > 1 ? seg.len * 0.75 : seg.len / 2); return [q2.x, q2.y]; };
  const allowed = (id: PointId) => (['fwd', 'back', 'two', 'none'] as Mode[]).filter((m) => segsOf(B, id).every((s) => parkingSides(B, s, m) !== null));
  const kerbLine = (seg: Seg, side: Side): Poly => mkPoly(offset(seg.poly.pts, kerbOffset(B, seg, modes[pointOfSeg(B, seg)!], side)));
  const cv = page.map.cv;
  let drag: { seg: Seg; side: Side; s0: number; s1: number; erase: boolean } | null = null;
  const world = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); return page.map.toWorld(e.clientX - r.left, e.clientY - r.top); };
  const nearestKerb = (w: Pt) => {
    let best: { seg: Seg; side: Side; s: number; d: number } | null = null;
    for (const id of POINTS) for (const seg of segsOf(B, id)) {
      if (modes[id] === 'none') continue;
      for (const side of ['L', 'R'] as Side[]) { const r = distToPoly(kerbLine(seg, side), w[0], w[1]); if (r.d < 4 && (!best || r.d < best.d)) best = { seg, side, s: r.s, d: r.d }; }
    }
    return best;
  };
  cv.addEventListener('pointerdown', (e) => {
    const w = world(e);
    if (tool === 'dir') {
      for (const id of POINTS) {
        const p = mid(id);
        if (Math.hypot(p[0] - w[0], p[1] - w[1]) * page.map.scale / page.map.dpr < 16) {
          const al = allowed(id), i = al.indexOf(modes[id]);
          modes = { ...modes, [id]: al[(i + 1) % al.length] };
          for (const seg of segsOf(B, id)) { const n = parkingSides(B, seg, modes[id]) ?? 0; const x = paint[seg.id]; if (n >= 1 && !x.L.length && !x.R.length) x.R = [[END, seg.len - END]]; if (n >= 2 && !x.L.length) x.L = [[END, seg.len - END]]; }
          msg = ''; changed(); return;
        }
      }
      return;
    }
    const k = nearestKerb(w);
    if (!k) return;
    const has = (paint[k.seg.id]?.[k.side] ?? []).some(([a, b]) => k.s >= a && k.s <= b);
    drag = { seg: k.seg, side: k.side, s0: k.s, s1: k.s, erase: has };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => { if (!drag) return; const r = distToPoly(kerbLine(drag.seg, drag.side), ...world(e)); drag.s1 = r.s; });
  cv.addEventListener('pointerup', () => {
    if (!drag) return;
    const { seg, side, erase } = drag;
    let a = Math.min(drag.s0, drag.s1), b = Math.max(drag.s0, drag.s1);
    if (b - a < SPOT) { a -= SPOT / 2; b += SPOT / 2; }
    a = Math.max(END, a); b = Math.min(seg.len - END, b);
    drag = null;
    const id = pointOfSeg(B, seg)!, n = parkingSides(B, seg, modes[id]) ?? 0;
    const x = paint[seg.id] ?? (paint[seg.id] = { L: [], R: [] });
    const other: Side = side === 'L' ? 'R' : 'L';
    if (!erase) {
      if (n === 0) { msg = 'אין כאן רוחב לחניה'; renderTools(); return; }
      if (n === 1 && x[other].length) { x[other] = []; msg = 'ברוחב הזה יש מקום לחניה רק בצד אחד, אז היא עברה לצד הזה'; } else msg = '';
      x[side] = merge([...x[side], [a, b]]);
    } else { x[side] = subtract(x[side], [a, b]); msg = ''; }
    changed();
  });

  // ---------- live parking spaces and cars looking for one ----------
  let spaces: { p: Pt; dx: number; dy: number; occ: boolean }[] = [];
  let cruisers: { poly: Poly; s: number; ev: { s: number; i: number }[] }[] = [];
  const tourPolys: { poly: Poly; ev: { s: number; i: number }[] }[] = [];
  function buildSpaces() {
    spaces = []; tourPolys.length = 0; cruisers = [];
    const idx = new Map<string, number>();
    for (const [seg, list] of res.spaces) {
      const id = pointOfSeg(B, seg)!;
      for (const sp of list) {
        const line = mkPoly(offset(seg.poly.pts, kerbOffset(B, seg, modes[id], sp.side)));
        const q2 = at(line, sp.s);
        idx.set(`${seg.id}:${sp.side}:${sp.s.toFixed(1)}`, spaces.length);
        spaces.push({ p: [q2.x, q2.y], dx: q2.dx, dy: q2.dy, occ: rand() < occ });
      }
    }
    for (const t of res.tours.slice(0, 40)) {
      const pts: Pt[] = [], ev: { s: number; i: number }[] = [];
      let d = 0;
      for (const a of t.arcs) {
        const ss = stripsOf(a.seg), lane = ss.findIndex((s) => s.kind === 'lane' && (s.dir === a.dir));
        const half = ss.reduce((x, s) => x + s.width, 0) / 2;
        let acc = 0, off = 0;
        ss.forEach((s, k) => { if (k === lane) off = half - acc - s.width / 2; acc += s.width; });
        const o = offset(a.seg.poly.pts, off);
        pts.push(...(a.dir === 'back' ? reverse(o) : o));
        for (const sp of res.spaces.get(a.seg) ?? []) {
          const i = idx.get(`${a.seg.id}:${sp.side}:${sp.s.toFixed(1)}`)!;
          ev.push({ s: d + (a.dir === 'fwd' ? sp.s : a.seg.len - sp.s), i });
        }
        d += a.seg.len;
      }
      ev.sort((x, y) => x.s - y.s);
      if (pts.length > 1) tourPolys.push({ poly: mkPoly(pts), ev });
    }
  }

  page.legend.innerHTML = `<span><i style="background:#e8590c"></i>מחפש חניה</span><span><i style="background:#2b2f36"></i>עובר בדרך</span><span><s style="background:#2e9e5b"></s>פנויה</span><span><s style="background:#9aa0a8"></s>תפוסה</span><span><s style="background:${C.planting}"></s>עצים</span>`;
  page.method.innerHTML = [
    'כמה חניות: לפי הרוחב. רחוב חד-סטרי משאיר מקום לחניה בשני הצדדים, דו-סטרי בצד אחד. 5.5 מ\' לכל חניה, בלי 6 מ\' ליד כל צומת ובלי בורות עצים קיימים.',
    'נגישות: לכל קטע בודקים מכל אחת מהכניסות לאזור אם יש דרך חוקית להגיע אליו (בלי פרסה), כמו בניתוח של יונתן בק.',
    'חיפוש: נהג נוסע לקטע שלו, ואם אין מקום ממשיך לקטע הקרוב שעוד לא בדק. כל חניה שהוא עובר פנויה בהסתברות (1 − תפוסה). החניות נספרות במקום שבו ציירתם אותן, ולכן חניה בתחילת הרחוב מקצרת את החיפוש יותר מחניה בסופו. החישוב מדויק, בלי מספרים אקראיים.',
    'תנועה עוברת: מודל התנועה של השאלה הראשונה. נהגים שיכולים לקצר דרך הרחובות הפנימיים עושים את זה, וזה מה שהרחוב סופג.',
    'הכיוונים של היום לקוחים מהשכבה העירונית, וכדאי לאמת אותם בשטח.',
  ].map((x) => `<li>${x}</li>`).join('');

  apply('today');
  life.warm(40);
  let acc = 0;
  loop(host, (dt0) => {
    const dt = dt0 * 1.5, m = page.map, ctx = m.ctx;
    life.step(dt);
    // spaces free up now and then; cars looking for parking arrive and take the first free one
    for (const s of spaces) if (s.occ && rand() < dt / 400) s.occ = false;
    acc += dt;
    if (acc > 3 && tourPolys.length) { acc = 0; const t = tourPolys[Math.floor(rand() * tourPolys.length)]; cruisers.push({ poly: t.poly, s: 0, ev: t.ev.map((x) => ({ ...x })) }); }
    for (const c of cruisers) {
      c.s += 5 * dt;
      while (c.ev.length && c.ev[0].s <= c.s) { const e = c.ev.shift()!; if (!spaces[e.i].occ) { spaces[e.i].occ = true; c.s = Infinity; break; } }
    }
    cruisers = cruisers.filter((c) => c.s < c.poly.len);
    m.drawBase();
    if (tool === 'paint') {
      ctx.setLineDash([3 * m.dpr, 3 * m.dpr]); ctx.strokeStyle = 'rgba(31,95,191,.55)'; ctx.lineWidth = 2 * m.dpr;
      for (const id of POINTS) for (const seg of segsOf(B, id)) if (modes[id] !== 'none') for (const side of ['L', 'R'] as Side[]) { m.path(kerbLine(seg, side).pts); ctx.stroke(); }
      ctx.setLineDash([]);
      if (drag) { const l = kerbLine(drag.seg, drag.side), a = Math.min(drag.s0, drag.s1), b = Math.max(drag.s0, drag.s1); ctx.strokeStyle = drag.erase ? '#d93a2b' : '#2e9e5b'; ctx.lineWidth = 6 * m.dpr; const p0 = at(l, a), p1 = at(l, b); ctx.beginPath(); ctx.moveTo(m.X(p0.x), m.Y(p0.y)); ctx.lineTo(m.X(p1.x), m.Y(p1.y)); ctx.stroke(); }
    }
    for (const s of spaces) m.rect(s.p[0] + s.dx * 2.4, s.p[1] + s.dy * 2.4, s.dx, s.dy, 4.6, 1.9, s.occ ? '#9aa0a8' : '#2e9e5b');
    life.draw(m);
    for (const c of cruisers) { const q2 = at(c.poly, c.s); m.rect(q2.x, q2.y, q2.dx, q2.dy, 4.5, 1.9, '#e8590c'); }
    // direction buttons
    POINTS.forEach((id, i) => {
      const p = mid(id), r = 13 * m.dpr;
      ctx.fillStyle = tool === 'dir' ? '#1f5fbf' : 'rgba(31,95,191,.55)'; ctx.beginPath(); ctx.arc(m.X(p[0]), m.Y(p[1]), r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.round(10 * m.dpr)}px Heebo, Arial`; ctx.fillText(String(i + 1), m.X(p[0]), m.Y(p[1]) - 6 * m.dpr);
      ctx.font = `700 ${Math.round(13 * m.dpr)}px Heebo, Arial`; ctx.fillText(dirGlyph(id), m.X(p[0]), m.Y(p[1]) + 4 * m.dpr);
    });
  });

  /** Arrow pointing the actual travel direction on screen. */
  function dirGlyph(id: PointId): string {
    const md = modes[id];
    if (md === 'two') return '⇄';
    if (md === 'none') return '✕';
    const seg = segsOf(B, id)[0], q2 = at(seg.poly, seg.len / 2);
    let ang = Math.atan2(q2.dy, q2.dx) * 180 / Math.PI; if (md === 'back') ang += 180;
    ang = ((ang % 360) + 360) % 360;
    return ['→', '↗', '↑', '↖', '←', '↙', '↓', '↘'][Math.round(ang / 45) % 8];
  }
}

function merge(iv: [number, number][]): [number, number][] {
  const s = iv.slice().sort((a, b) => a[0] - b[0]), out: [number, number][] = [];
  for (const x of s) { const l = out[out.length - 1]; if (l && x[0] <= l[1] + 0.5) l[1] = Math.max(l[1], x[1]); else out.push([x[0], x[1]]); }
  return out;
}
function subtract(iv: [number, number][], [a, b]: [number, number]): [number, number][] {
  const out: [number, number][] = [];
  for (const [p, q] of iv) { if (q <= a || p >= b) { out.push([p, q]); continue; } if (p < a) out.push([p, a]); if (q > b) out.push([b, q]); }
  return out.filter(([p, q]) => q - p >= SPOT);
}
