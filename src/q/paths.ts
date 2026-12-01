// Question 3: draw passages through the block; walking time from homes to the garden and the bus,
// and across the block between its surrounding streets.
import { mkPoly, at, type Pt } from '../engine/geom';
import type { Block } from '../model/block';
import { stripsFor } from '../model/block';
import { baseGraph, evaluate, snap, routeWalk, gardenPolys, anchorTime, type Passage, type WalkResult } from '../model/walk';
import { makePage, tabs, fmt, animate, legend, openPop, closePop, setEmpty } from '../app/page';
import { kpiHtml } from '../app/kpi';
import { attachHistory } from '../app/state';
import { person, COL, TOK, walkRamp } from '../ui/draw';
import { Life } from '../ui/life';
import { rand } from '../ui/particles';
import { assign, specFromSettings } from '../model/assign';

interface Q { title: string; intro: string; scenarios: { id: string; name: string; desc: string; passages: Pt[][] }[] }

export function mountPaths(host: HTMLElement, B: Block) {
  const q = (B.cfg as unknown as { questions: { paths: Q } }).questions.paths;
  const TODAY = B.today;
  const stripsOf = (seg: Parameters<typeof stripsFor>[2]) => stripsFor(B, TODAY, seg);
  const page = makePage(host, B, q, stripsOf);
  const G0 = baseGraph(B);
  const base = evaluate(B, G0, []);
  const life = new Life(B, stripsOf);
  life.setResult(assign(B, TODAY, specFromSettings(TODAY), { carScale: 0.6 }));
  life.carScale = 0.6;
  const garden = gardenPolys(B);
  let passages: Passage[] = [], scen = 'today', res: WalkResult = base;
  let drawing: Pt[] | null = null, focus: number | null = null;
  let trips: { pts: Pt[]; t: number; label: string }[] = [];

  let commit = () => {};
  const apply = (id: string) => { scen = id; passages = (q.scenarios.find((s) => s.id === id)?.passages ?? []).map((pts) => ({ pts })); recompute(); commit(); };
  function recompute() {
    res = passages.length ? evaluate(B, G0, passages, base) : base;
    life.setWalkGraph(res.wg.G, res.D, res.gardenAnchors);
    tabs(page.tabs, [...q.scenarios, ...(scen === 'mine' ? [{ id: 'mine', name: 'שלי' }] : [])], scen, apply);
    page.what.textContent = q.scenarios.find((s) => s.id === scen)?.desc ?? 'המשעולים שציירתם.';
    renderKpi(); renderTools();
    if (focus !== null) showHome(focus);
  }
  const dm = (v: number, b: number) => { const x = (v - b) * 60; return Math.abs(x) < 3 ? '' : `<span class="dchip ${x < 0 ? 'dg' : 'dr'}">${x < 0 ? '▼' : '▲'} ${fmt(Math.abs(x))} שניות לעומת היום</span>`; };
  function renderKpi() {
    const sec = (v: number) => v * 60;
    page.kpi.innerHTML = kpiHtml([
      { icon: 'walk', value: `${fmt(res.toGarden, 1)} דק'`, label: 'מהבית לגינה', delta: dm(res.toGarden, base.toGarden), info: 'ממוצע לכל הבתים בבלוק, בדרך הקצרה ביותר: מדרכות, מעברי חצייה, הטיילת בשדרה ושבילי הגינה.' },
      { icon: 'bus', value: `${fmt(res.toBus, 1)} דק'`, label: 'לתחנת האוטובוס הקרובה', delta: dm(res.toBus, base.toBus), info: 'ממוצע לכל הבתים, לתחנה הקרובה לכל בית.' },
      { icon: 'walk', value: `${fmt(res.cross, 1)} דק'`, label: 'לחצות את הבלוק', delta: dm(res.cross, base.cross), info: 'ממוצע בין נקודות על רחובות מקיפים שונים: 4 פינות ו-2 נקודות לאורך כל רחוב.' },
      { icon: 'walk', value: fmt(res.gainers), label: 'בתים שחוסכים דקה או יותר', info: `מתוך ${fmt(res.doorAnchors.length)} בתים בבלוק, בדרך לגינה או לתחנה.${passages.length ? '' : ' ציירו משעול כדי לראות מי מרוויח.'}` },
    ]);
    void sec;
    // the passages drawn so far, in the inspector (remove one at a time)
    setEmpty(page, `<h3>משעולים</h3>${passages.length ? `<ul class="ilist">${res.wg.passages.map((p, i) => `<li><button data-i="${i}"><span class="nm">משעול ${i + 1}</span><span class="tag">${fmt(p.len)} מ' · מחיקה ×</span></button></li>`).join('')}</ul>` : '<p class="insp-hint">עוד אין משעולים. לחצו "צייר משעול" וסמנו מעבר בין הבתים, או לחצו על בית כדי לראות את הדרך שלו.</p>'}`,
      (el) => el.querySelectorAll<HTMLButtonElement>('[data-i]').forEach((b) => (b.onclick = () => { passages = passages.filter((_, k) => k !== +b.dataset.i!); scen = 'mine'; recompute(); commit(); })));
  }
  function renderTools() {
    page.tools.innerHTML = drawing
      ? `<button class="primary" id="t-done" ${drawing.length < 2 ? 'disabled' : ''}>סיים</button><button id="t-cancel">בטל</button>`
      : `<button class="primary" id="t-draw">+ צייר משעול</button>${passages.length ? '<button id="t-clear">מחק משעולים</button>' : ''}`;
    page.ctx.textContent = drawing
      ? 'לחצו על המפה: נקודה ליד מדרכה, נקודות בין הבתים, ונקודה ליד מדרכה אחרת. לחיצה כפולה או "סיים" מסיימת.'
      : 'לחצו על נקודה של בית כדי לראות את הדרך שלו לגינה ולתחנה. "צייר משעול" מוסיף מעבר בין הבתים.';
    const on = (id: string, f: () => void) => { const b = page.tools.querySelector<HTMLButtonElement>('#' + id); if (b) b.onclick = f; };
    on('t-draw', () => { drawing = []; focus = null; closePop(page); renderTools(); });
    on('t-done', finish);
    on('t-cancel', () => { drawing = null; renderTools(); });
    on('t-clear', () => { passages = []; scen = 'mine'; recompute(); commit(); });
  }
  function finish() {
    const added = !!drawing && drawing.length >= 2;
    if (added) { passages = [...passages, { pts: drawing!.map((p) => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10] as Pt) }]; scen = 'mine'; }
    drawing = null; recompute();
    if (added) commit();
  }

  // home click: routes to the garden and the bus, with times
  let homeRoutes: Pt[][] = [];
  function showHome(i: number) {
    const G = res.wg.G, D = res.D, a = res.doorAnchors[i];
    const gi = res.gardenAnchors.reduce((b, g, k) => (anchorTime(G, D, a, g) < anchorTime(G, D, a, res.gardenAnchors[b]) ? k : b), 0);
    const si = res.stopAnchors.reduce((b, s, k) => (anchorTime(G, D, a, s) < anchorTime(G, D, a, res.stopAnchors[b]) ? k : b), 0);
    homeRoutes = [routeWalk(G, D, a, res.gardenAnchors[gi], () => 1).pts, routeWalk(G, D, a, res.stopAnchors[si], () => 1).pts];
    const t = (s: number) => `${fmt(s / 60, 1)} דק'`;
    const d = (now: number, was: number) => (was - now >= 5 ? ` <span class="dg">(−${fmt(was - now)} ש')</span>` : '');
    const px = page.map.X(a.p[0]) / page.map.dpr, py = page.map.Y(a.p[1]) / page.map.dpr;
    openPop(page, px, py, `<h3>מהבית הזה</h3><p>לגינה: <b>${t(res.garden[i])}</b>${d(res.garden[i], base.garden[i])}</p><p>לתחנה הקרובה: <b>${t(res.bus[i])}</b>${d(res.bus[i], base.bus[i])}</p><p class="muted small">הדרך מסומנת על המפה. כולל המתנה ממוצעת ברמזור במעברי חצייה.</p>`);
    page.pop.querySelector<HTMLButtonElement>('.x')!.onclick = () => { focus = null; homeRoutes = []; closePop(page); };
  }

  const cv = page.map.cv;
  cv.addEventListener('click', (e) => {
    const r = cv.getBoundingClientRect();
    const w = page.map.toWorld(e.clientX - r.left, e.clientY - r.top);
    if (drawing) {
      if (!drawing.length) { const a = snap(res.wg.G, w); if (a && Math.hypot(a.p[0] - w[0], a.p[1] - w[1]) < 25) drawing.push(a.p); }
      else drawing.push(w);
      renderTools(); return;
    }
    let best = -1, bd = 8;
    res.doorAnchors.forEach((a, i) => { const d = Math.hypot(a.p[0] - w[0], a.p[1] - w[1]); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) { focus = best; showHome(best); } else { focus = null; homeRoutes = []; closePop(page); }
  });
  cv.addEventListener('dblclick', () => { if (drawing) finish(); });

  legend(page, [
    { label: 'בית: דקות הליכה לגינה, 0 עד 4+', draw: (c, w, h) => { const g = c.createLinearGradient(2, 0, w - 2, 0); for (const t of [0, 0.5, 1]) g.addColorStop(t, walkRamp(t)); c.fillStyle = g; c.beginPath(); c.roundRect(2, h * 0.28, w - 4, h * 0.44, h * 0.2); c.fill(); }, hint: 'בהיר: עד דקה. כהה: 4 דקות ויותר' },
    { label: 'חוסך דקה או יותר', draw: (c, w, h) => { c.strokeStyle = TOK.good; c.lineWidth = h * 0.12; c.beginPath(); c.arc(w / 2, h / 2, h * 0.32, 0, Math.PI * 2); c.stroke(); } },
    { label: 'משעול', draw: (c, w, h) => { c.setLineDash([5, 3]); c.strokeStyle = TOK.ink; c.lineWidth = h * 0.2; c.beginPath(); c.moveTo(2, h / 2); c.lineTo(w - 2, h / 2); c.stroke(); } },
    { label: 'שביל בגינה / טיילת', draw: (c, w, h) => { c.strokeStyle = '#e9dcc0'; c.lineWidth = h * 0.32; c.lineCap = 'round'; c.beginPath(); c.moveTo(4, h / 2); c.lineTo(w - 4, h / 2); c.stroke(); } },
    { label: 'הולך רגל', draw: (c, w, h) => person(c, w / 2, h / 2, h * 0.18, COL.ped) },
  ]);
  page.hover = (w) => {
    if (drawing) return { html: drawing.length ? 'לחצו להוסיף נקודה' : 'לחצו ליד מדרכה כדי להתחיל', cursor: 'crosshair' };
    const i = res.doorAnchors.findIndex((a) => Math.hypot(a.p[0] - w[0], a.p[1] - w[1]) < 8);
    return i >= 0 ? { html: `בית: ${fmt(res.garden[i] / 60, 1)} דק' לגינה. לחצו לראות את הדרך.`, cursor: 'pointer' } : null;
  };
  page.method.innerHTML = [
    'רשת ההליכה: שתי המדרכות של כל רחוב, מעברי החצייה בצמתים והרחובות הפנימיים (גם שבילים להולכי רגל בלבד). משעול שמציירים מתחבר למדרכה הקרובה בשני קצותיו.',
    'מהירות הליכה 1.3 מ\' לשנייה. במעבר חצייה מרומזר מוסיפים את ההמתנה הממוצעת לירוק, כ-14 שניות. במעבר בלי רמזור 2 שניות.',
    `בתים: לכל בניין בבלוק (שכבת המבנים העירונית) יש כניסה במדרכה הקרובה. הגינה: ${B.cfg.garden.name}, ונכנסים אליה מהמדרכות שלאורכה.`,
    'חציית הבלוק: 12 נקודות קבועות על הרחובות המקיפים (4 פינות ו-2 נקודות לאורך כל רחוב). מחשבים את הממוצע על כל זוג נקודות שנמצאות על רחובות שונים. על המפה מוצגות חציות אקראיות.',
    'הזמנים הם הדרך הקצרה ביותר, ומחושבים מחדש בדיוק בכל שינוי.',
  ].map((x) => `<li>${x}</li>`).join('');

  apply('today');
  commit = attachHistory(page, {
    get: () => ({ scen, passages }),
    set: (s: { scen: string; passages: Passage[] }) => { scen = s.scen; passages = s.passages; drawing = null; recompute(); },
    today: () => apply('today'),
    isToday: () => scen === 'today',
  });
  life.warm(40);
  let tt = 0;
  animate(page, (dt) => {
    life.step(dt);
    // the highlighted crossings run on screen time, whatever the speed
    const real = dt / page.sim.speed;
    tt += real;
    for (const t of trips) t.t += real;
    trips = trips.filter((t) => t.t < 3.4);
    if (tt > 3.5 && res.crossPts.length > 1) {
      tt = 0;
      const i = Math.floor(rand() * res.crossPts.length);
      let j = Math.floor(rand() * res.crossPts.length);
      if (res.crossPts[i].streets.some((s) => res.crossPts[j].streets.includes(s))) j = (j + 4) % res.crossPts.length;
      const a = res.crossPts[i].a, b = res.crossPts[j].a;
      trips.push({ pts: routeWalk(res.wg.G, res.D, a, b, () => 1).pts, t: 0, label: `${fmt(anchorTime(res.wg.G, res.D, a, b) / 60, 1)} דק'` });
    }
  }, () => {
    const m = page.map, ctx = m.ctx;
    m.drawBase();
    // garden
    ctx.strokeStyle = 'rgba(46,158,91,.9)'; ctx.lineWidth = 2.5 * m.dpr; for (const g of garden) { m.path(g, true); ctx.stroke(); }
    // passages
    ctx.setLineDash([6 * m.dpr, 4 * m.dpr]); ctx.strokeStyle = TOK.ink; ctx.lineWidth = 4 * m.dpr; ctx.lineCap = 'round';
    for (const p of res.wg.passages) { m.path(p.pts); ctx.stroke(); }
    if (drawing?.length) { ctx.strokeStyle = '#111214'; m.path(drawing); ctx.stroke(); }
    ctx.setLineDash([]);
    for (const p of drawing ?? []) m.dot(p[0], p[1], 4 * m.dpr, '#111214');
    // random crossings
    for (const t of trips) {
      const al = Math.max(0, 1 - t.t / 3.4);
      ctx.strokeStyle = `rgba(17,18,20,${0.75 * al})`; ctx.lineWidth = 3 * m.dpr; m.path(t.pts); ctx.stroke();
      const e = t.pts[t.pts.length - 1];
      ctx.fillStyle = `rgba(17,18,20,${al})`; ctx.font = `700 ${Math.round(12 * m.dpr)}px Heebo, Arial`; ctx.textAlign = 'center';
      ctx.fillText(t.label, m.X(e[0]), m.Y(e[1]) - 8 * m.dpr);
    }
    for (const r of homeRoutes) { ctx.strokeStyle = 'rgba(28,31,36,.85)'; ctx.lineWidth = 3.5 * m.dpr; m.path(r); ctx.stroke(); }
    // homes: small squares (people are dots) coloured by minutes to the garden; a green ring when they gained
    res.doorAnchors.forEach((a, i) => {
      const s = res.garden[i], r = (i === focus ? 5.5 : 3.8) * m.dpr, x = m.X(a.p[0]), y = m.Y(a.p[1]);
      ctx.fillStyle = walkRamp(s / 240); ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2 * m.dpr;
      ctx.beginPath(); ctx.roundRect(x - r, y - r, 2 * r, 2 * r, r * 0.35); ctx.fill(); ctx.stroke();
      if (base.garden[i] - s >= 30 || base.bus[i] - res.bus[i] >= 30) { ctx.strokeStyle = TOK.good; ctx.lineWidth = 2 * m.dpr; ctx.beginPath(); ctx.arc(x, y, r + 3 * m.dpr, 0, Math.PI * 2); ctx.stroke(); }
    });
    life.draw(m);
    life.drawSignals(m);
  });
  void mkPoly; void at;
}
