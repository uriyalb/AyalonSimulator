// Question 2: directions of the inner streets, where the parking goes along the kerb, and (where the block
// has one configured) a public underground garage reached by ramps in the street.
import { mkPoly, offset, at, distToPoly, cut, type Pt, type Poly } from '../engine/geom';
import type { Block, Seg } from '../model/block';
import { stripsFor, treeDots } from '../model/block';
import {
  parking, points, pointName, todayModes, parkingSides, segsOf, pointOfSeg, defaultPaint, fitPaint, modeStrips, kerbOffset, effMode, rampOf, tunnelFlow,
  type Mode, type PointId, type ParkingResult, type Paint, type Side,
} from '../model/parking';
import { evalGarage, garageCfg, defaultExits, garageWalk, streetCrossWait, walkNet, pedSegs, type Garage, type GarageEval, type GarageWalk, type Ramp, type RampType } from '../model/garage';
import { makePage, tabs, fmt, delta, animate, legend, stripSwatch, live, modeSwitch, openPop, closePop, setEmpty } from '../app/page';
import { kpiHtml, type Kpi } from '../app/kpi';
import { attachHistory } from '../app/state';
import { Life } from '../ui/life';
import { ParkLife, SPOT_LEN, BAY_W } from '../ui/parklife';
import { C } from '../ui/basemap';
import { vehicle, bay, stairs, person, COL, TOK } from '../ui/draw';
import { snap, routeWalk } from '../model/walk';

interface Scenario { id: string; name: string; desc: string; modes: Record<PointId, Mode>; garage?: Garage }
interface Q { title: string; intro: string; scenarios: Scenario[] }
type Tool = 'dir' | 'paint' | 'garage';
const MODE_TXT: Record<Mode, string> = { fwd: 'חד-סטרי', back: 'חד-סטרי', two: 'דו-סטרי', none: 'להולכי רגל בלבד' };
const TYPE_TXT: Record<RampType, string> = { in: 'כניסה', out: 'יציאה', two: 'כניסה ויציאה' };
const END = 6, SPOT = 5.5;

export function mountParking(host: HTMLElement, B: Block) {
  const q = (B.cfg as unknown as { questions: { parking: Q } }).questions.parking;
  const GC = garageCfg(B);
  const trees = treeDots(B.raw);
  const TODAY = B.today, TODAY_MODES = todayModes(B), POINTS = points(B);
  let modes: Record<PointId, Mode> = { ...TODAY_MODES }, paint: Paint = defaultPaint(B, modes), scen = 'today', occ = 0.95;
  let tool: Tool = 'dir';
  let garage: Garage | null = null, selRamp = -1;
  let ge: GarageEval = evalGarage(B, null, modes), gw: GarageWalk | null = null;
  const stripsOf = (seg: Seg) => { const p = pointOfSeg(B, seg); return p ? modeStrips(B, seg, modes[p], paint) : stripsFor(B, TODAY, seg); };
  const page = makePage(host, B, q, stripsOf);
  const life = new Life(B, stripsOf);
  life.carScale = 0.6;
  const park = new ParkLife(B, life);
  let base: ParkingResult, res: ParkingResult, waitBase = 0, wait = 0;
  let msg = '', hiPoint: PointId | null = null, ped = new Set<string>(), tunnel = 0;

  const apply = (id: string) => {
    scen = id;
    const sc = q.scenarios.find((s) => s.id === id);
    modes = { ...TODAY_MODES, ...(sc?.modes ?? {}) };
    garage = sc?.garage ? JSON.parse(JSON.stringify(sc.garage)) : null;
    selRamp = -1; closePop(page);
    ge = evalGarage(B, garage, modes);
    paint = defaultPaint(B, modes);
    recompute(); commit();
  };
  let commit = () => {};
  function recompute() {
    // today, without a garage
    evalGarage(B, null, TODAY_MODES);
    base = parking(B, TODAY_MODES, occ, defaultPaint(B, TODAY_MODES), trees);
    // the current layout (the garage's ramps change the strips of their segments)
    ge = evalGarage(B, garage, modes);
    paint = fitPaint(B, modes, paint);
    res = parking(B, modes, occ, paint, trees, ge);
    ped = pedSegs(B, modes);
    waitBase = GC ? streetCrossWait(B, base.traffic) : 0;
    wait = GC ? streetCrossWait(B, res.traffic, ped) : 0;
    tunnel = ge.tunnel ? tunnelFlow(res.traffic, ge.sink) : 0;
    if (garage && ge.active) {
      if (!garage.exits?.length) garage.exits = defaultExits(B, ge);
      gw = garageWalk(B, ge, garage.exits, B.cfg.assumptions.carOcc, ped);
    } else gw = null;
    park.garage.cap = ge.active ? garage!.spaces : 0;
    park.garage.occ = Math.min(park.garage.cap, park.garage.occ || Math.round(park.garage.cap * 0.85));
    life.setResult(res.traffic);
    page.map.invalidate();
    park.rebuild(res, modes, res.occ);
    tabs(page.tabs, [...q.scenarios, ...(scen === 'mine' ? [{ id: 'mine', name: 'שלי' }] : [])], scen, apply);
    page.what.textContent = q.scenarios.find((s) => s.id === scen)?.desc ?? 'הכיוונים, החניות והחניון שקבעתם.';
    renderKpi(); renderTools(); renderChips(); renderLegend(); setLive();
    if (selRamp >= 0 && garage?.ramps[selRamp]) showRamp(selRamp);
  }
  const changed = () => { scen = 'mine'; recompute(); commit(); };

  function renderKpi() {
    const total = res.spots + (ge.active ? garage!.spaces : 0);
    const kerb: Kpi = { icon: 'park', value: fmt(total), label: ge.active ? 'מקומות חניה, ברחוב ובחניון' : 'חניות ברחובות הפנימיים', delta: delta(total, base.spots, true),
      info: ge.active ? `${fmt(res.spots)} ברחוב ו-${fmt(garage!.spaces)} בחניון.` : 'לפי הרוחב והכיוון של כל קטע, בלי 6 מ\' ליד כל צומת ובלי בורות עצים.' };
    const cruise: Kpi = { icon: 'car', value: `${fmt(res.cruise)} מ'`, label: 'נסיעה עד שמוצאים חניה', delta: delta(res.cruise, base.cruise, false, ' מ\''),
      info: `ממוצע לכל הנהגים שמחפשים חניה ברחוב, כ-${fmt(res.cruiseTime / 60, 1)} דקות. תלוי בתפוסה ובסדר שבו הרחובות מובילים מחניה לחניה.` };
    if (ge.active && gw) {
      page.kpi.innerHTML = kpiHtml([kerb, cruise,
        { icon: 'garage', value: fmt(ge.induced), label: 'נסיעות חדשות בשעה בגלל החניון', bad: ge.queue,
          delta: ge.queue ? `<span class="dchip dr">תור ברחוב: הרמפה מקבלת ${fmt(ge.rampCap)} בשעה</span>` : '',
          info: `${fmt(ge.entries)} נכנסים ו-${fmt(ge.exits)} יוצאים בשעה. ביחזקאל עד ${fmt(res.innerCars)} מכוניות בשעה (היום ${fmt(base.innerCars)}).${ge.tunnel ? ` במנהרה עוברות ${fmt(tunnel)} מכוניות בשעה בלי לחנות.` : ''}` },
        { icon: 'walk', value: `${fmt(gw.toHome, 1)} דק'`, label: 'הליכה מהחניון הביתה', delta: delta(wait, waitBase, false, ' ש\' המתנה לחצייה'),
          info: `${fmt(gw.people)} הולכים בשעה בין המדרגות לבתים. לחצות את יחזקאל: ${fmt(wait)} שניות המתנה (היום ${fmt(waitBase)}).${ped.size ? ` ${ped.size === 1 ? 'קטע אחד' : `${ped.size} קטעים`} להולכי רגל בלבד.` : ''}` },
      ]);
    } else {
      const nIn = B.cfg.arms.filter((a) => a.dir !== 'out').length;
      page.kpi.innerHTML = kpiHtml([kerb, cruise,
        { icon: 'car', value: fmt(res.through), label: 'מכוניות בשעה שמקצרות דרך', delta: delta(res.through, base.through, false), bad: res.through > base.through * 1.2 + 10,
          info: 'נהגים שעוברים ברחובות הפנימיים בדרך למקום אחר, לפי מודל התנועה. זה הקטע העמוס מביניהם.' },
        { icon: 'cross', value: fmt(res.singleEntry), label: 'קטעים עם כניסה אחת', delta: delta(res.singleEntry, base.singleEntry, false), bad: res.singleEntry > 0,
          info: `קטעים עם חניות שמגיעים אליהם רק מאחת מ-${nIn} הכניסות לאזור. מי שמגיע מכניסה אחרת עושה סיבוב.` },
      ]);
    }
  }
  function renderTools() {
    const items: { id: Tool; label: string; icon: string }[] = [{ id: 'dir', label: 'כיוון', icon: '⇄' }, { id: 'paint', label: 'חניה', icon: 'P' }];
    if (GC) items.push({ id: 'garage', label: 'חניון', icon: '↧' });
    modeSwitch(page.tools, items, tool, (id) => { tool = id as Tool; msg = ''; selRamp = -1; closePop(page); renderTools(); renderLegend(); });
    const o = document.createElement('label');
    o.className = 'mini park'; o.title = 'כמה מהחניות ברחוב תפוסות בשעת השיא (הנחה)';
    o.innerHTML = `תפוסה <input type="range" min="0.85" max="0.99" step="0.01" value="${occ}"><b>${Math.round(occ * 100)}%</b>`;
    const inp = o.querySelector('input')!;
    inp.oninput = () => { o.querySelector('b')!.textContent = `${Math.round(+inp.value * 100)}%`; };
    inp.onchange = () => { occ = +inp.value; recompute(); commit(); };
    page.tools.appendChild(o);
    const ctx = {
      dir: 'לחצו על חץ ברחוב כדי לבחור כיוון לקטע, או להפוך אותו לרחוב להולכי רגל.',
      paint: 'גררו לאורך הקו המקווקו כדי לצייר חניה. גרירה על חניה קיימת מוחקת אותה.',
      garage: garage?.ramps.length ? 'לחצו על רמפה כדי לשנות אותה, או גררו את הקצוות שלה ואת המדרגות.' : 'גררו לאורך יחזקאל, בכיוון הנסיעה, כדי לצייר רמפה לחניון (30 עד 70 מטר).',
    }[tool];
    page.ctx.innerHTML = `${ctx}${msg ? ` <span class="warn">${msg}</span>` : ''}${ge.msg && tool === 'garage' ? ` <span class="warn">${ge.msg}</span>` : ''}`;
  }
  /** The segments in the inspector (while nothing is being edited): direction, spaces and access, click to change. */
  function renderChips() {
    const nIn = B.cfg.arms.filter((a) => a.dir !== 'out').length;
    page.below.innerHTML = '';
    setEmpty(page, `<h3>הקטעים</h3><p class="insp-hint">בחרו קטע, כאן או בחץ שעל המפה, כדי לשנות את הכיוון שלו.</p><ul class="ilist">${res.perPoint.map((x) => {
      const segs = segsOf(B, x.id), m = effMode(B, segs[0], modes[x.id]), ch = modes[x.id] !== TODAY_MODES[x.id];
      return `<li><button data-p="${x.id}"><span class="nm">${pointName(B, x.id)}${ch ? ' <span class="tag">· שונה</span>' : ''}</span><span class="tag">${m === 'fwd' || m === 'back' ? `${arrowFor(x.id, m)} ` : ''}${MODE_TXT[m]}</span>
        <span class="sub">${x.spots} חניות${x.spots ? ` · ${x.reach === nIn ? 'מכל הכניסות' : `מ-${x.reach} מתוך ${nIn} כניסות`}` : ''}</span></button></li>`;
    }).join('')}</ul>`, (el) => el.querySelectorAll<HTMLButtonElement>('[data-p]').forEach((b) => {
      b.onclick = () => chooseMode(b.dataset.p!);
      b.onmouseenter = () => { hiPoint = b.dataset.p!; }; b.onmouseleave = () => { hiPoint = null; };
      b.onfocus = () => { hiPoint = b.dataset.p!; }; b.onblur = () => { hiPoint = null; };
    }));
  }
  function renderLegend() {
    const items = [
      { label: 'מחפש חניה', draw: (c: CanvasRenderingContext2D, w: number, h: number, k: number) => vehicle(c, w * 0.85, h / 2, 0, 4.5, 1.9, k, COL.search, 'car', 1, 'rgba(242,169,0,.32)') },
      { label: 'עובר בדרך', draw: (c: CanvasRenderingContext2D, w: number, h: number, k: number) => vehicle(c, w * 0.8, h / 2, 0, 4.5, 1.9, k, COL.car[0]) },
      { label: 'ויתר', draw: (c: CanvasRenderingContext2D, w: number, h: number, k: number) => vehicle(c, w * 0.8, h / 2, 0, 4.5, 1.9, k, COL.gaveup) },
      { label: 'חניה פנויה', draw: (c: CanvasRenderingContext2D, w: number, h: number, k: number) => bay(c, w / 2, h / 2, 0, 5, 2, k, false) },
      { label: 'חניה תפוסה', draw: (c: CanvasRenderingContext2D, w: number, h: number, k: number) => bay(c, w / 2, h / 2, 0, 5, 2, k, true) },
      { label: 'עצים', draw: stripSwatch(C.planting) },
    ];
    if (GC && (tool === 'garage' || garage)) items.push(
      { label: 'רמפה לחניון', draw: (c, w, h) => { const g = c.createLinearGradient(0, 0, w, 0); g.addColorStop(0, '#9aa0a8'); g.addColorStop(1, '#2b2f36'); c.fillStyle = g; c.fillRect(2, h * 0.2, w - 4, h * 0.6); } },
      { label: 'מדרגות לחניון', draw: (c, w, h) => stairs(c, w / 2, h / 2, h * 0.38) },
      { label: 'הולכים מהחניון', draw: (c, w, h) => { c.strokeStyle = 'rgba(252,102,144,.45)'; c.lineWidth = h * 0.35; c.beginPath(); c.moveTo(2, h / 2); c.lineTo(w - 2, h / 2); c.stroke(); person(c, w / 2, h / 2, h * 0.16, COL.ped); } },
    );
    legend(page, items);
  }
  let panel: ReturnType<typeof live> | null = null, panelSig = '';
  function setLive() {
    const series = [
      { key: 'parked', label: 'חונות עכשיו', color: COL.parked },
      { key: 'searching', label: 'מחפשות חניה', color: COL.search, plot: true },
      { key: 'free', label: 'חניות פנויות', color: COL.free, plot: true },
      { key: 'gaveUp', label: 'ויתרו מ-08:00', color: COL.gaveup },
      ...(ge.active ? [{ key: 'garage', label: `בחניון (מתוך ${fmt(garage!.spaces)})`, color: COL.garage }] : []),
    ];
    const sig = series.map((s) => s.key + s.label).join();
    if (sig === panelSig && panel) return;
    panelSig = sig;
    panel = live(page, series, 'הדמיה: מכוניות מגיעות, מחפשות, חונות ועוזבות. המספרים שמתחת מחושבים במודל.');
  }

  // ---------- garage ramps ----------
  const gsegs = (): Seg[] => (GC?.segs ?? []).map((id) => B.byId.get(id)!).filter(Boolean);
  function showRamp(i: number) {
    const r = ge.ramps[i];
    if (!r || !garage) return;
    const q2 = at(r.line, r.line.len / 2), px = page.map.X(q2.x) / page.map.dpr, py = page.map.Y(q2.y) / page.map.dpr;
    const [mn, mx, st] = GC!.spaces;
    openPop(page, px, py, `<h3>חניון ציבורי מתחת ליחזקאל</h3>
      <label class="slider">מקומות בחניון: <b id="g-n">${fmt(garage.spaces)}</b><input type="range" id="g-sp" min="${mn}" max="${mx}" step="${st}" value="${garage.spaces}"></label>
      <div class="prow"><span class="pl">רמפה ${i + 1}</span><span class="segc">${(['in', 'out', 'two'] as RampType[]).map((t) => `<button data-t="${t}" class="${r.ramp.type === t ? 'on' : ''}">${TYPE_TXT[t]}</button>`).join('')}</span>
        <button id="g-flip" title="הפוך את כיוון הנסיעה ברמפה">⇄ כיוון</button><button id="g-del" class="danger" title="מחק את הרמפה">מחק</button></div>
      <p class="${r.ok ? 'muted' : 'warn'} small">${r.msg || (r.closes ? '' : `ליד הרמפה נשאר נתיב ${MODE_TXT[r.surface]}. רוחב הרמפה ${fmt(r.w, 1)} מ'.`)}</p>
      ${garage.ramps.length > 1 ? `<label class="chk"><input type="checkbox" id="g-thr" ${garage.through ? 'checked' : ''}> מנהרה: אפשר לנסוע מתחת לרחוב מרמפה לרמפה בלי לחנות</label>` : ''}`);
    const thr = page.pop.querySelector<HTMLInputElement>('#g-thr');
    if (thr) thr.onchange = () => { garage!.through = thr.checked; changed(); };
    const sp = page.pop.querySelector<HTMLInputElement>('#g-sp')!;
    sp.oninput = () => { page.pop.querySelector('#g-n')!.textContent = fmt(+sp.value); };
    sp.onchange = () => { garage!.spaces = +sp.value; changed(); };
    page.pop.querySelectorAll<HTMLButtonElement>('[data-t]').forEach((b) => (b.onclick = () => { garage!.ramps[i].type = b.dataset.t as RampType; changed(); }));
    page.pop.querySelector<HTMLButtonElement>('#g-flip')!.onclick = () => { const x = garage!.ramps[i]; [x.s0, x.s1] = [x.s1, x.s0]; changed(); };
    page.pop.querySelector<HTMLButtonElement>('#g-del')!.onclick = () => { garage!.ramps.splice(i, 1); if (!garage!.ramps.length) garage = null; selRamp = -1; closePop(page); changed(); };
    page.pop.querySelector<HTMLButtonElement>('.x')!.onclick = () => { selRamp = -1; closePop(page); };
  }
  /** A small chooser on the street: the two one-way directions, two-way, or pedestrians only. */
  function chooseMode(id: PointId) {
    const p = mid(id), px = page.map.X(p[0]) / page.map.dpr, py = page.map.Y(p[1]) / page.map.dpr;
    const al = allowed(id), cur = modes[id];
    const label = (m: Mode) => m === 'fwd' || m === 'back' ? `${arrowFor(id, m)} ${dirWord(id, m)}` : m === 'two' ? '⇄ דו-סטרי' : '🚶 הולכי רגל בלבד';
    openPop(page, px, py, `<h3>${pointName(B, id)}</h3><div class="choose">${(['fwd', 'back', 'two', 'none'] as Mode[]).map((m) => `<button data-m="${m}" class="${m === cur ? 'on' : ''}" ${al.includes(m) ? '' : 'disabled title="אין מספיק רוחב"'}>${label(m)}</button>`).join('')}</div>
      <p class="muted small">${GC?.segs.includes(segsOf(B, id)[0].id) ? 'גם ברחוב להולכי רגל אפשר לרדת לחניון מהצומת, וללכת לאורך כל הרחוב.' : 'רחוב להולכי רגל בלבד נהיה מדרכה אחת רחבה.'}</p>`);
    page.pop.querySelectorAll<HTMLButtonElement>('[data-m]').forEach((b) => (b.onclick = () => {
      modes = { ...modes, [id]: b.dataset.m as Mode };
      for (const seg of segsOf(B, id)) { const n = parkingSides(B, seg, modes[id]) ?? 0; const x = paint[seg.id]; if (n >= 1 && !x.L.length && !x.R.length) x.R = [[END, seg.len - END]]; if (n >= 2 && !x.L.length) x.L = [[END, seg.len - END]]; }
      msg = ''; closePop(page); changed();
    }));
  }
  const arrowFor = (id: PointId, m: Mode) => { const w = dirWord(id, m); return w.includes('צפונ') ? '↑' : w.includes('דרומ') ? '↓' : w.includes('מזרח') ? '→' : '←'; };

  /** Keep a ramp inside its segment and between the allowed lengths, in its drawing direction. */
  function clampRamp(r: Ramp, seg: Seg): Ramp {
    const dirn = r.s1 >= r.s0 ? 1 : -1;
    let len = Math.abs(r.s1 - r.s0);
    len = Math.max(GC!.minLen, Math.min(GC!.maxLen, len, seg.len - 2 * END));
    let s0 = Math.max(END, Math.min(seg.len - END, r.s0));
    let s1 = s0 + dirn * len;
    if (s1 > seg.len - END) { s1 = seg.len - END; s0 = s1 - len; }
    if (s1 < END) { s1 = END; s0 = s1 + len; }
    return { ...r, s0, s1 };
  }

  // ---------- map interaction ----------
  const mid = (id: PointId): Pt => { const segs = segsOf(B, id); const seg = segs[0]; const q2 = at(seg.poly, segs.length > 1 ? seg.len * 0.75 : seg.len / 2); return [q2.x, q2.y]; };
  const allowed = (id: PointId) => (['fwd', 'back', 'two', 'none'] as Mode[]).filter((m) => segsOf(B, id).every((s) => parkingSides(B, s, m) !== null));
  const kerbLine = (seg: Seg, side: Side): Poly => mkPoly(offset(seg.poly.pts, kerbOffset(B, seg, modes[pointOfSeg(B, seg)!], side)));
  const cv = page.map.cv;
  const px2m = (px: number) => (px * page.map.dpr) / page.map.scale;
  let drag: { seg: Seg; side: Side; s0: number; s1: number; erase: boolean } | null = null;
  let rdrag: { kind: 'new' | 's0' | 's1' | 'exit'; i: number; seg?: Seg; s0: number; s1: number; moved: boolean } | null = null;
  const world = (e: PointerEvent) => { const r = cv.getBoundingClientRect(); return page.map.toWorld(e.clientX - r.left, e.clientY - r.top); };
  const nearestKerb = (w: Pt) => {
    let best: { seg: Seg; side: Side; s: number; d: number } | null = null;
    for (const id of POINTS) for (const seg of segsOf(B, id)) {
      if (effMode(B, seg, modes[id]) === 'none' && !(parkingSides(B, seg, modes[id]) ?? 0)) continue;
      for (const side of ['L', 'R'] as Side[]) { const r = distToPoly(kerbLine(seg, side), w[0], w[1]); if (r.d < 4 && (!best || r.d < best.d)) best = { seg, side, s: r.s, d: r.d }; }
    }
    return best;
  };
  const pointAt = (w: Pt): PointId | null => { for (const id of POINTS) { const p = mid(id); if (Math.hypot(p[0] - w[0], p[1] - w[1]) < px2m(16)) return id; } return null; };
  const handleAt = (w: Pt) => {
    for (let i = 0; i < ge.ramps.length; i++) for (const end of ['s0', 's1'] as const) {
      const r = ge.ramps[i], q2 = at(r.line, end === 's0' ? 0 : r.line.len);
      if (Math.hypot(q2.x - w[0], q2.y - w[1]) < px2m(12)) return { i, end };
    }
    return null;
  };
  const exitAt = (w: Pt) => (garage?.exits ?? []).findIndex((p) => Math.hypot(p[0] - w[0], p[1] - w[1]) < px2m(12));
  const rampAt = (w: Pt) => ge.ramps.findIndex((r) => distToPoly(r.line, w[0], w[1]).d < r.w / 2 + px2m(4));
  const gsegAt = (w: Pt) => { let best: { seg: Seg; s: number; d: number } | null = null; for (const seg of gsegs()) { const r = distToPoly(seg.poly, w[0], w[1]); if (r.d < 7 && (!best || r.d < best.d)) best = { seg, s: r.s, d: r.d }; } return best; };
  const bayAt = (w: Pt) => park.bays.find((b) => Math.hypot(b.p[0] - w[0], b.p[1] - w[1]) < 2.8);

  page.hover = (w) => {
    if (tool === 'dir') {
      const id = pointAt(w);
      if (id) { const m = effMode(B, segsOf(B, id)[0], modes[id]); return { html: `<b>${pointName(B, id)}</b>: ${MODE_TXT[m]}${m === 'fwd' || m === 'back' ? ` (${dirWord(id)})` : ''}. לחצו להחלפה.`, cursor: 'pointer' }; }
    }
    if (tool === 'paint') { const k = nearestKerb(w); if (k) return { html: 'גררו כדי לצייר חניה כאן', cursor: 'crosshair' }; }
    if (tool === 'garage') {
      if (exitAt(w) >= 0) return { html: 'מדרגות לחניון. גררו להזזה.', cursor: 'grab' };
      if (handleAt(w)) return { html: 'גררו כדי לשנות את אורך הרמפה', cursor: 'ew-resize' };
      const ri = rampAt(w);
      if (ri >= 0) { const r = ge.ramps[ri]; return { html: `<b>רמפת ${TYPE_TXT[r.ramp.type]}</b> לחניון. ${r.ok ? 'לחצו לעריכה.' : r.msg}`, cursor: 'pointer' }; }
      if (gsegAt(w)) return { html: 'גררו לאורך הרחוב, בכיוון הנסיעה, כדי לצייר רמפה', cursor: 'crosshair' };
    }
    const b = bayAt(w);
    if (b) return { html: b.occ ? 'חניה תפוסה' : 'חניה פנויה' };
    if (garage?.exits?.length && exitAt(w) >= 0) return { html: 'מדרגות לחניון' };
    return null;
  };
  function dirWord(id: PointId, mm?: Mode): string {
    const seg = segsOf(B, id)[0], q2 = at(seg.poly, seg.len / 2), m = mm ?? effMode(B, seg, modes[id]);
    let ang = Math.atan2(q2.dy, q2.dx) * 180 / Math.PI; if (m === 'back') ang += 180;
    ang = ((ang % 360) + 360) % 360;
    return ['מזרחה', 'צפון-מזרחה', 'צפונה', 'צפון-מערבה', 'מערבה', 'דרום-מערבה', 'דרומה', 'דרום-מזרחה'][Math.round(ang / 45) % 8];
  }

  cv.addEventListener('pointerdown', (e) => {
    const w = world(e);
    if (tool === 'dir') {
      const id = pointAt(w);
      if (id) chooseMode(id);
      return;
    }
    if (tool === 'garage') {
      const ex = exitAt(w);
      if (ex >= 0) { rdrag = { kind: 'exit', i: ex, s0: 0, s1: 0, moved: false }; }
      else {
        const h = handleAt(w);
        if (h) { const r = garage!.ramps[h.i]; rdrag = { kind: h.end, i: h.i, seg: B.byId.get(r.seg), s0: r.s0, s1: r.s1, moved: false }; }
        else {
          const ri = rampAt(w);
          if (ri >= 0) { selRamp = ri; showRamp(ri); return; }
          const g = gsegAt(w);
          if (!g) return;
          rdrag = { kind: 'new', i: -1, seg: g.seg, s0: g.s, s1: g.s, moved: false };
        }
      }
      page.dragging = true; cv.setPointerCapture(e.pointerId);
      return;
    }
    const k = nearestKerb(w);
    if (!k) return;
    const has = (paint[k.seg.id]?.[k.side] ?? []).some(([a, b]) => k.s >= a && k.s <= b);
    drag = { seg: k.seg, side: k.side, s0: k.s, s1: k.s, erase: has };
    page.dragging = true; cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    if (drag) { const r = distToPoly(kerbLine(drag.seg, drag.side), ...world(e)); drag.s1 = r.s; }
    if (rdrag) {
      const w = world(e);
      rdrag.moved = true;
      if (rdrag.kind === 'exit') { garage!.exits![rdrag.i] = w; return; }
      const s = distToPoly(rdrag.seg!.poly, w[0], w[1]).s;
      if (rdrag.kind === 's0') rdrag.s0 = s; else rdrag.s1 = s;
    }
  });
  cv.addEventListener('pointerup', () => {
    page.dragging = false;
    if (rdrag) {
      const d = rdrag; rdrag = null;
      if (d.kind === 'exit') {
        const { G } = walkNet(B, ped), a = snap(G, garage!.exits![d.i], ['sidewalk', 'lev']);
        if (a) garage!.exits![d.i] = a.p;
        changed(); return;
      }
      if (d.kind === 'new') {
        if (Math.abs(d.s1 - d.s0) < 3) return; // a click, not a drag
        if (!garage) garage = { spaces: GC!.spaces[3], ramps: [] };
        // a second ramp complements the first (entry -> exit); a ramp on the same segment replaces it
        const same = garage.ramps.findIndex((r) => r.seg === d.seg!.id);
        const type: RampType = garage.ramps.length && same < 0 ? (garage.ramps[0].type === 'in' ? 'out' : garage.ramps[0].type === 'out' ? 'in' : 'two') : 'in';
        const r = clampRamp({ seg: d.seg!.id, s0: d.s0, s1: d.s1, type: same >= 0 ? garage.ramps[same].type : type }, d.seg!);
        if (same >= 0) garage.ramps[same] = r; else if (garage.ramps.length >= 2) garage.ramps[1] = r; else garage.ramps.push(r);
        selRamp = same >= 0 ? same : Math.min(1, garage.ramps.length - 1);
        garage.exits = undefined;
      } else {
        const r = garage!.ramps[d.i];
        garage!.ramps[d.i] = clampRamp({ ...r, s0: d.s0, s1: d.s1 }, d.seg!);
        selRamp = d.i;
      }
      changed(); return;
    }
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

  // ---------- garage pieces on the map ----------
  life.onCar = (r, v) => {
    if (r.d === ge.sink) { v.col = COL.garage; v.onEnd = () => { park.garage.occ = Math.min(park.garage.cap, park.garage.occ + 1); }; }
    if (r.o === ge.sink) { v.col = COL.garage; park.garage.occ = Math.max(0, park.garage.occ - 1); }
  };
  function drawRamps() {
    const m = page.map, c = m.ctx;
    for (const [i, r] of ge.ramps.entries()) {
      const L = r.line.len, n = Math.max(6, Math.round(L / 3));
      for (let k = 0; k < n; k++) {
        // darker toward the bottom of the ramp (cars drive s0 -> s1; an exit climbs, so the dark end is at s0)
        const t = (k + 0.5) / n, depth = r.ramp.type === 'out' ? 1 - t : r.ramp.type === 'two' ? t : t;
        const pts = cut(r.line, (L * k) / n, (L * (k + 1)) / n + 0.3);
        const A = offset(pts, r.w / 2), Bp = offset(pts, -r.w / 2);
        c.fillStyle = `rgb(${Math.round(190 - 150 * depth)},${Math.round(194 - 150 * depth)},${Math.round(200 - 148 * depth)})`;
        m.path([...A, ...Bp.reverse()], true); c.fill();
      }
      c.strokeStyle = r.ok ? '#3a3f47' : '#d93a2b'; c.lineWidth = Math.max(1.5, 0.3 * m.scale);
      if (!r.ok) c.setLineDash([5 * m.dpr, 4 * m.dpr]);
      m.path(offset(r.line.pts, r.w / 2)); c.stroke(); m.path(offset(r.line.pts, -r.w / 2)); c.stroke();
      c.setLineDash([]);
      // chevrons in the driving direction (both ways for a two-way ramp)
      c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = Math.max(1.2, 0.3 * m.scale);
      for (let s = 6; s < L - 3; s += 8) {
        for (const sgn of r.ramp.type === 'two' ? [1, -1] : [1]) {
          const q2 = at(r.line, s), z = 0.9, o = r.ramp.type === 'two' ? sgn * r.w / 4 : 0, ox = -q2.dy * o, oy = q2.dx * o;
          c.beginPath();
          c.moveTo(m.X(q2.x + ox - sgn * q2.dx * z - q2.dy * z), m.Y(q2.y + oy - sgn * q2.dy * z + q2.dx * z));
          c.lineTo(m.X(q2.x + ox + sgn * q2.dx * z * 0.6), m.Y(q2.y + oy + sgn * q2.dy * z * 0.6));
          c.lineTo(m.X(q2.x + ox - sgn * q2.dx * z + q2.dy * z), m.Y(q2.y + oy - sgn * q2.dy * z - q2.dx * z));
          c.stroke();
        }
      }
      if (tool === 'garage') for (const s of [0, L]) { const q2 = at(r.line, s); c.fillStyle = i === selRamp ? '#111214' : '#fff'; c.strokeStyle = '#111214'; c.lineWidth = 2 * m.dpr; c.beginPath(); c.arc(m.X(q2.x), m.Y(q2.y), 5.5 * m.dpr, 0, Math.PI * 2); c.fill(); c.stroke(); }
    }
  }
  /** The tunnel under the street, a faint dashed band. */
  function drawTunnel() {
    if (!ge.tunnel) return;
    const m = page.map, c = m.ctx;
    c.save(); c.setLineDash([8 * m.dpr, 6 * m.dpr]); c.lineCap = 'round';
    c.strokeStyle = 'rgba(43,47,54,.35)'; c.lineWidth = 5 * m.scale; m.path(ge.tunnel); c.stroke();
    c.restore();
  }
  function drawGarageWalk() {
    if (!gw || !gw.edges.size) return;
    const m = page.map, c = m.ctx, { G } = walkNet(B, ped);
    c.strokeStyle = 'rgba(252,102,144,.34)'; c.lineCap = 'round'; c.lineJoin = 'round';
    for (const [e, f] of gw.edges) { c.lineWidth = Math.min(12, 1.5 + f / 12) * m.dpr; m.path(G.edges[e].poly.pts); c.stroke(); }
  }
  let walkAcc = 0;
  /** People walking from the garage's stairs to homes and back (illustration). */
  function garageWalkers(dt: number) {
    if (!gw || !gw.stairs.length || !gw.people) return;
    walkAcc += dt * (gw.people / 3600) * 0.6;
    const { G, D } = life.walkGraph;
    while (walkAcc >= 1) {
      walkAcc -= 1;
      const st = gw.stairs[Math.floor(Math.random() * gw.stairs.length)], other = life.randomAnchor();
      const [a, b] = Math.random() < 0.5 ? [st, other] : [other, st];
      const r = routeWalk(G, D, a, b, Math.random);
      life.walkers.add(r.pts, r.stops, COL.garage);
    }
  }

  page.method.innerHTML = [
    'כמה חניות: לפי הרוחב. רחוב חד-סטרי משאיר מקום לחניה בשני הצדדים, דו-סטרי בצד אחד. 5.5 מ\' לכל חניה, בלי 6 מ\' ליד כל צומת ובלי בורות עצים קיימים.',
    'נגישות: לכל קטע בודקים מכל אחת מהכניסות לאזור אם יש דרך חוקית להגיע אליו (בלי פרסה), כמו בניתוח של יונתן בק.',
    'חיפוש: נהג נוסע לקטע שלו, ואם אין מקום ממשיך לקטע הקרוב שעוד לא בדק. כל חניה שהוא עובר פנויה בהסתברות (1 − תפוסה). החישוב מדויק, בלי מספרים אקראיים.',
    'תנועה עוברת: מודל התנועה של השאלה הראשונה. נהגים שיכולים לקצר דרך הרחובות הפנימיים עושים את זה.',
    ...(GC ? [
      `חניון: רמפה חד-סטרית ברוחב ${GC.rampW.one} מ' ודו-סטרית ברוחב ${GC.rampW.two} מ'. אם לצד הרמפה לא נשאר רוחב לנתיבים של הקטע, הוא נהיה חד-סטרי או נסגר לתנועה עוברת. חניה ברחוב נשארת רק ברצועה של הרמפה, לפניה ואחריה.`,
      `ביקוש: ${GC.turnover} תנועות לכל מקום בשעת שיא, חצי נכנסים וחצי יוצאים. ${Math.round(GC.induced * 100)}% מהן נסיעות חדשות שלא היו קורות בלי החניון (ביקוש מושרה), והשאר נהגים שהיו מחפשים חניה ברחוב, ולכן התפוסה ברחוב יורדת. הנסיעות לחניון ומהחניון נכנסות למודל התנועה מכל הכניסות לאזור.`,
      `נתיב כניסה עם מחסום מקבל כ-${GC.laneCap} מכוניות בשעה. מעבר לזה נוצר תור ברחוב.`,
      'הליכה: מכל אחת מהמדרגות לכל בית בבלוק בדרך הקצרה, ברשת ההליכה של השאלה השלישית. רצועה כתומה עבה יותר = יותר הולכים מהחניון.',
      'המתנה לחציית יחזקאל: נוסחת ההמתנה להולך רגל במעבר בלי רמזור של HCM. ההמתנה גדלה מהר כשהתנועה ברחוב גדלה.',
    ] : []),
    'המכוניות, החניות שמתפנות והמונים "על המפה עכשיו" הם הדמיה אקראית. הזמן במפה מהיר יותר מהמציאות, וחניה נמשכת בה כרבע שעה.',
  ].map((x) => `<li>${x}</li>`).join('');

  apply('today');
  const round = (pt: Paint) => JSON.parse(JSON.stringify(pt, (_, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v)));
  commit = attachHistory(page, {
    get: () => ({ scen, modes, paint: round(paint), garage, occ }),
    set: (s: { scen: string; modes: typeof modes; paint: Paint; garage: Garage | null; occ: number }) => {
      scen = s.scen; modes = { ...TODAY_MODES, ...s.modes }; paint = s.paint; garage = s.garage; occ = s.occ; selRamp = -1; closePop(page);
      recompute();
    },
    today: () => { occ = 0.95; apply('today'); },
    isToday: () => scen === 'today' && occ === 0.95,
  });
  for (let t = 0; t < 120; t += 0.25) { life.step(0.25); park.step(0.25); }
  animate(page, (dt) => {
    life.step(dt); park.step(dt); garageWalkers(dt);
  }, () => {
    const m = page.map, ctx = m.ctx;
    m.drawBase();
    if (hiPoint) m.halo(segsOf(B, hiPoint), 'rgba(17,18,20,.18)');
    if (tool === 'paint') {
      ctx.setLineDash([3 * m.dpr, 3 * m.dpr]); ctx.strokeStyle = 'rgba(17,18,20,.55)'; ctx.lineWidth = 2 * m.dpr;
      for (const id of POINTS) for (const seg of segsOf(B, id)) {
        const n = parkingSides(B, seg, modes[id]) ?? 0, r = rampOf(B, seg);
        if (!n) continue;
        for (const side of ['L', 'R'] as Side[]) { if (r && r.side !== side) continue; m.path(kerbLine(seg, side).pts); ctx.stroke(); }
      }
      ctx.setLineDash([]);
      if (drag) { const l = kerbLine(drag.seg, drag.side), a = Math.min(drag.s0, drag.s1), b = Math.max(drag.s0, drag.s1); ctx.strokeStyle = drag.erase ? TOK.bad : TOK.good; ctx.lineWidth = 6 * m.dpr; const p0 = at(l, a), p1 = at(l, b); ctx.beginPath(); ctx.moveTo(m.X(p0.x), m.Y(p0.y)); ctx.lineTo(m.X(p1.x), m.Y(p1.y)); ctx.stroke(); }
    }
    if (tool === 'garage') {
      ctx.setLineDash([6 * m.dpr, 4 * m.dpr]); ctx.strokeStyle = 'rgba(91,60,196,.6)'; ctx.lineWidth = 2.5 * m.dpr;
      for (const seg of gsegs()) { m.path(seg.poly.pts); ctx.stroke(); }
      ctx.setLineDash([]);
      if (rdrag && rdrag.kind !== 'exit' && rdrag.seg) {
        const a = rdrag.s0, b = rdrag.s1, p0 = at(rdrag.seg.poly, a), p1 = at(rdrag.seg.poly, b);
        ctx.strokeStyle = 'rgba(17,18,20,.85)'; ctx.lineWidth = 7 * m.dpr; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(m.X(p0.x), m.Y(p0.y)); ctx.lineTo(m.X(p1.x), m.Y(p1.y)); ctx.stroke();
      }
    }
    drawTunnel();
    drawRamps();
    drawGarageWalk();
    park.draw(m);
    life.draw(m);
    life.drawSignals(m);
    for (const [i, p] of (ge.active ? garage?.exits ?? [] : []).entries()) stairs(ctx, m.X(p[0]), m.Y(p[1]), (rdrag?.kind === 'exit' && rdrag.i === i ? 9 : 7) * m.dpr, rdrag?.kind === 'exit' && rdrag.i === i);
    // direction pills on the streets
    if (tool === 'dir' || hiPoint) POINTS.forEach((id) => dirPill(id, tool === 'dir'));
    panel?.update(page.sim.t, park.counts());
  });

  /** A pill on the street with an arrow in the real driving direction (or ⇄ / ✕). */
  function dirPill(id: PointId, active: boolean) {
    const m = page.map, c = m.ctx, p = mid(id), x = m.X(p[0]), y = m.Y(p[1]);
    const seg = segsOf(B, id)[0], md = effMode(B, seg, modes[id]), q2 = at(seg.poly, seg.len * (segsOf(B, id).length > 1 ? 0.75 : 0.5));
    const ang = Math.atan2(-q2.dy, q2.dx) + (md === 'back' ? Math.PI : 0), r = Math.max(8, Math.min(12, m.scale / m.dpr * 3.2)) * m.dpr; // scales with the map, 8 to 12 px
    c.globalAlpha = active ? 1 : 0.7;
    // a solid disc like the mode icons: ink for car directions, pink for a pedestrian street
    c.fillStyle = md === 'none' ? COL.ped : '#111214';
    c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill();
    c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 1.5 * m.dpr; c.stroke();
    c.save(); c.translate(x, y); c.strokeStyle = c.fillStyle = '#fff'; c.lineWidth = 2.2 * m.dpr; c.lineCap = 'round'; c.lineJoin = 'round';
    const z = r * 0.55;
    if (md === 'none') {
      c.beginPath(); c.arc(0, -z * 0.62, z * 0.24, 0, Math.PI * 2); c.fill();
      c.beginPath(); c.moveTo(0, -z * 0.25); c.lineTo(0, z * 0.3); c.moveTo(0, z * 0.3); c.lineTo(-z * 0.4, z * 0.85); c.moveTo(0, z * 0.3); c.lineTo(z * 0.4, z * 0.85); c.moveTo(-z * 0.45, 0); c.lineTo(z * 0.45, -z * 0.1); c.stroke();
    } else {
      c.rotate(ang);
      if (md === 'two') {
        for (const sy of [-z * 0.45, z * 0.45]) { const d = sy < 0 ? 1 : -1; c.beginPath(); c.moveTo(-z * d, sy); c.lineTo(z * d, sy); c.stroke(); c.beginPath(); c.moveTo(z * d, sy); c.lineTo(z * d - 4 * m.dpr * d, sy - 3 * m.dpr); c.lineTo(z * d - 4 * m.dpr * d, sy + 3 * m.dpr); c.closePath(); c.fill(); }
      } else { c.beginPath(); c.moveTo(-z, 0); c.lineTo(z * 0.4, 0); c.stroke(); c.beginPath(); c.moveTo(z, 0); c.lineTo(z * 0.1, -z * 0.6); c.lineTo(z * 0.1, z * 0.6); c.closePath(); c.fill(); }
    }
    c.restore(); c.globalAlpha = 1;
  }
  void SPOT_LEN; void BAY_W;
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
