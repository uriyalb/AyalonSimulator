// Question 2: directions on Hissin and Lev Avraham vs parking, access and through traffic.
import { mkPoly, offset, reverse, at, type Pt } from '../engine/geom';
import type { Block, Seg, Strip } from '../model/block';
import { TODAY, stripsFor, stripOffsets } from '../model/block';
import { parking, POINTS, TODAY_MODES, parkingSides, rowOf, segOf, spots, type Mode, type PointId, type ParkingResult } from '../model/parking';
import { makePage, tabs, fmt, delta, loop } from '../app/page';
import { C } from '../ui/basemap';
import type { Arc } from '../model/assign';

interface Q { title: string; intro: string; scenarios: { id: string; name: string; desc: string; modes: Partial<Record<PointId, Mode>> }[] }
const NAMES: Record<PointId, string> = { his0: 'חיסין, מתרס"ט', his1: 'חיסין, אמצע מזרחי', his2: 'חיסין, אמצע מערבי', his3: 'חיסין, לדיזנגוף', lev: 'לב אברהם' };

export function modeStrips(B: Block, seg: Seg, mode: Mode): Strip[] {
  const row = rowOf(B, seg), sides = parkingSides(B, seg, mode) ?? 0;
  if (mode === 'none') return [{ kind: 'sidewalk', width: row }];
  const lanes: Strip[] = mode === 'two' ? [{ kind: 'lane', width: 2.9, dir: 'back' }, { kind: 'lane', width: 2.9, dir: 'fwd' }] : [{ kind: 'lane', width: 3.2, dir: mode }];
  const used = lanes.reduce((a, s) => a + s.width, 0) + sides * 2.1, sw = (row - used) / 2;
  const P: Strip = { kind: 'parking', width: 2.1 };
  return [{ kind: 'sidewalk', width: sw }, ...(sides >= 2 ? [P] : []), ...lanes, ...(sides >= 1 ? [P] : []), { kind: 'sidewalk', width: sw }];
}

export function mountParking(host: HTMLElement, B: Block) {
  const q = (B.cfg as unknown as { questions: { parking: Q } }).questions.parking;
  let modes: Record<PointId, Mode> = { ...TODAY_MODES }, scen = 'today', occ = 0.95;
  const pointOf = new Map<Seg, PointId>(POINTS.map((id) => [segOf(B, id), id]));
  const stripsOf = (seg: Seg) => (pointOf.has(seg) ? modeStrips(B, seg, modes[pointOf.get(seg)!]) : stripsFor(B, TODAY, seg));
  const page = makePage(host, B, q, stripsOf);
  let base: ParkingResult, res: ParkingResult;

  const apply = (id: string) => { scen = id; modes = { ...TODAY_MODES, ...(q.scenarios.find((s) => s.id === id)?.modes ?? {}) }; recompute(); };
  function recompute() {
    base = parking(B, TODAY_MODES, occ);
    res = parking(B, modes, occ);
    page.map.invalidate();
    tabs(page.tabs, [...q.scenarios, ...(scen === 'mine' ? [{ id: 'mine', name: 'שלי' }] : [])], scen, apply);
    page.what.textContent = q.scenarios.find((s) => s.id === scen)?.desc ?? 'הכיוונים שבחרתם.';
    renderKpi(); renderControls(); renderBottom(); buildAnim();
  }

  function renderKpi() {
    page.kpi.innerHTML = `
      <div class="good"><b>${fmt(res.spots)}</b>חניות ברחובות הפנימיים<small>${delta(res.spots, base.spots, true)}</small></div>
      <div><b>${fmt(res.cruise)} מ'</b>נסיעה ממוצעת עד שמוצאים חניה<small>כ-${fmt(res.cruiseTime / 60, 1)} דקות. ${delta(res.cruise, base.cruise, false, ' מ\'')}</small></div>
      <div class="${res.through > base.through * 1.2 + 10 ? 'bad' : ''}"><b>${fmt(res.through)}</b>מכוניות בשעה שעוברות בחיסין רק כקיצור דרך<small>${delta(res.through, base.through, false)}</small></div>
      <div class="${res.singleEntry ? 'bad' : ''}"><b>${res.singleEntry}</b>קטעים שנכנסים אליהם רק ממקום אחד<small>${res.giveUp > 0.01 ? `${fmt(res.giveUp * 100)}% מהנהגים מוותרים אחרי 2.5 ק"מ` : 'מתוך 7 כניסות לאזור'}</small></div>`;
  }

  function renderControls() {
    const label = (id: PointId, m: Mode) => id === 'lev'
      ? { fwd: 'מבן ציון פנימה', back: 'החוצה לבן ציון', two: 'דו-סטרי', none: 'סגור לרכב' }[m]
      : { fwd: 'לכיוון דיזנגוף', back: 'לכיוון תרס"ט', two: 'דו-סטרי', none: 'סגור לרכב' }[m];
    page.controls.innerHTML = `<div class="points">${POINTS.map((id, i) => {
      const seg = segOf(B, id);
      return `<div class="pt"><span class="badge">${i + 1}</span><span class="pn">${NAMES[id]}<small>${spots(B, seg, modes[id])} חניות</small></span>
        <span class="seg">${(['fwd', 'back', 'two', 'none'] as Mode[]).map((m) => `<button data-p="${id}" data-m="${m}" class="${modes[id] === m ? 'on' : ''}" ${parkingSides(B, seg, m) === null ? 'disabled title="צר מדי"' : ''}>${label(id, m)}</button>`).join('')}</span></div>`;
    }).join('')}</div>
      <label class="slider">כמה מהחניות תפוסות: <b id="occv">${Math.round(occ * 100)}%</b><input type="range" id="occ" min="0.85" max="0.99" step="0.01" value="${occ}"></label>`;
    page.controls.querySelectorAll<HTMLButtonElement>('button[data-p]').forEach((b) => (b.onclick = () => { modes = { ...modes, [b.dataset.p as PointId]: b.dataset.m as Mode }; scen = 'mine'; recompute(); }));
    const o = page.controls.querySelector<HTMLInputElement>('#occ')!;
    o.oninput = () => { occ = +o.value; page.controls.querySelector('#occv')!.textContent = `${Math.round(occ * 100)}%`; };
    o.onchange = () => recompute();
  }

  function renderBottom() {
    const rows = res.perSeg.map((x, i) => `<tr><td><span class="badge">${i + 1}</span> ${NAMES[x.id]}</td><td>${x.spots}</td><td>${x.spots ? (x.reach === 7 ? '<span class="ok">מכל מקום</span>' : x.reach <= 1 ? `<span class="no">מ-${x.reach} בלבד</span>` : `מ-${x.reach}`) : '—'}</td><td>${x.loop ? `${fmt(Math.round(x.loop / 10) * 10)} מ'` : '—'}</td></tr>`).join('');
    page.bottom.innerHTML = `<h2 style="margin-top:0">כל קטע: חניות, מאיפה מגיעים, וכמה ארוך הסיבוב חזרה</h2>
      <div class="tblwrap"><table class="tbl"><tr><th>קטע</th><th>חניות</th><th>נגיש מכמה כניסות (מתוך 7)</th><th>סיבוב חוזר</th></tr>${rows}</table></div>
      <p class="muted small">"סיבוב חוזר" הוא הדרך הקצרה שבה מי שלא מצא חניה בקטע חוזר אליו. כשהוא ארוך, מי שמחפש חניה מסתובב יותר.</p>`;
  }

  // ---------- animation ----------
  let cruisers: { poly: ReturnType<typeof mkPoly>; s: number }[] = [];
  let through: { poly: ReturnType<typeof mkPoly>; s: number; v: number }[] = [];
  let spotsDraw: { p: Pt; dx: number; dy: number; free: boolean }[] = [];
  const laneLine = (a: Arc): Pt[] => {
    const ss = stripsOf(a.seg), offs = stripOffsets(ss);
    const i = ss.findIndex((s) => s.kind === 'lane' && s.dir === a.dir);
    const pts = offset(a.seg.poly.pts, i >= 0 ? offs[i] : 0);
    return a.dir === 'back' ? reverse(pts) : pts;
  };
  function buildAnim() {
    cruisers = res.tours.slice(0, 8).map((arcs, k) => { const pts: Pt[] = []; for (const a of arcs) pts.push(...laneLine(a)); const poly = mkPoly(pts); return { poly, s: (k * 97) % Math.max(1, poly.len) }; });
    spotsDraw = [];
    let h = 7;
    for (const id of POINTS) {
      const seg = segOf(B, id), ss = stripsOf(seg), offs = stripOffsets(ss);
      ss.forEach((s, i) => {
        if (s.kind !== 'parking') return;
        const line = mkPoly(offset(seg.poly.pts, offs[i]));
        const n = Math.max(0, Math.floor((seg.len - 12) / 5.5));
        for (let j = 0; j < n; j++) { const q = at(line, 6 + (j + 0.5) * 5.5); h = (h * 1103515245 + 12345) % 2147483648; spotsDraw.push({ p: [q.x, q.y], dx: q.dx, dy: q.dy, free: h / 2147483648 > occ }); }
      });
    }
    through = [];
    for (const seg of B.bySt.his) {
      const arcsH = segArcs(seg);
      for (const a of arcsH) { const poly = mkPoly(laneLine(a)); const n = Math.round((res.through / 3600) * (poly.len / 8)); for (let j = 0; j < Math.min(6, n); j++) through.push({ poly, s: (j * poly.len) / Math.max(1, n), v: 8 }); }
    }
  }
  const segArcs = (seg: Seg) => {
    const m = modes[pointOf.get(seg)!];
    const arcs: Arc[] = [];
    if (m === 'fwd' || m === 'two') arcs.push({ seg, dir: 'fwd' } as Arc);
    if (m === 'back' || m === 'two') arcs.push({ seg, dir: 'back' } as Arc);
    return arcs;
  };

  page.legend.innerHTML = `<span><i style="background:#e8590c;border-radius:2px;width:14px;height:7px"></i>מחפש חניה</span><span><i style="background:#2b2f36;border-radius:2px;width:14px;height:7px"></i>עובר בדרך</span><span><s style="background:#2e9e5b"></s>חניה פנויה</span><span><s style="background:${C.parking}"></s>חניה תפוסה</span><span><span class="badge">1</span> נקודת החלטה</span>`;
  page.method.innerHTML = [
    'מספר החניות לפי הרוחב: רחוב חד-סטרי משאיר מקום לחניה בשני הצדדים, דו-סטרי בצד אחד. 5.5 מטר לכל חניה.',
    'נגישות: לכל קטע בודקים מכל אחת מ-7 הכניסות לאזור אם יש דרך חוקית להגיע אליו, בלי פרסה ולפי כיווני הנסיעה. כמו בניתוח של יונתן בק.',
    'חיפוש חניה: נהג נכנס, נוסע לקטע שלו ומשם ממשיך לקטע הקרוב שעוד לא בדק. כל חניה שהוא עובר פנויה בהסתברות (1 − תפוסה), ולכן אפשר לחשב בדיוק את המרחק הממוצע עד שהוא מוצא. בלי מספרים אקראיים.',
    'תנועה עוברת: אותו מודל תנועה כמו בשאלה הראשונה. נהגים שיכולים לקצר דרך חיסין עושים את זה, וזה מה שהרחוב סופג.',
    'הכיוונים של היום לקוחים מהשכבה העירונית, וכדאי לאמת אותם בשטח.',
  ].map((x) => `<li>${x}</li>`).join('');

  apply('today');
  loop(host, (dt) => {
    const m = page.map;
    m.drawBase();
    for (const s of spotsDraw) m.rect(s.p[0] + s.dx * 2.2, s.p[1] + s.dy * 2.2, s.dx, s.dy, 4.4, 1.8, s.free ? '#2e9e5b' : '#9aa0a8');
    for (const t of through) { t.s = (t.s + t.v * dt) % t.poly.len; const q = at(t.poly, t.s); m.rect(q.x, q.y, q.dx, q.dy, 4.5, 1.9, '#2b2f36'); }
    for (const c of cruisers) { c.s = (c.s + 4.5 * dt) % c.poly.len; const q = at(c.poly, c.s); m.rect(q.x, q.y, q.dx, q.dy, 4.5, 1.9, '#e8590c'); }
    // decision badges
    POINTS.forEach((id, i) => {
      const seg = segOf(B, id), q = at(seg.poly, seg.len / 2), r = 9 * m.dpr;
      const ctx = m.ctx;
      ctx.fillStyle = '#1f5fbf'; ctx.beginPath(); ctx.arc(m.X(q.x), m.Y(q.y), r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#fff'; ctx.font = `700 ${Math.round(12 * m.dpr)}px Heebo, Arial`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(i + 1), m.X(q.x), m.Y(q.y));
    });
  });
}
