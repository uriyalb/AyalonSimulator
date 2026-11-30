// Question 3: draw passages through the block and see the walking time saved.
import { mkPoly, at, type Pt } from '../engine/geom';
import type { Block } from '../model/block';
import { TODAY, stripsFor } from '../model/block';
import { baseGraph, evaluate, fromPoint, routePts, snap, type Passage, type WalkResult } from '../model/walk';
import { makePage, tabs, fmt, loop } from '../app/page';

interface Q { title: string; intro: string; scenarios: { id: string; name: string; desc: string; passages: Pt[][] }[] }

export function mountPaths(host: HTMLElement, B: Block) {
  const q = (B.cfg as unknown as { questions: { paths: Q } }).questions.paths;
  const page = makePage(host, B, q, (seg) => stripsFor(B, TODAY, seg));
  const G0 = baseGraph(B);
  const base = evaluate(B, G0, []);
  let passages: Passage[] = [], scen = 'today', res: WalkResult = base;
  let mode: 'view' | 'draw' | 'iso' = 'view', drawing: Pt[] = [], iso: { p: Pt; t: Float64Array } | null = null;

  const apply = (id: string) => { scen = id; passages = (q.scenarios.find((s) => s.id === id)?.passages ?? []).map((pts) => ({ pts })); recompute(); };
  function recompute() {
    res = passages.length ? evaluate(B, G0, passages, base) : base;
    if (iso) iso = { p: iso.p, t: fromPoint(res.wg.G, res.D, iso.p) };
    tabs(page.tabs, [...q.scenarios, ...(scen === 'mine' ? [{ id: 'mine', name: 'שלי' }] : [])], scen, apply);
    page.what.textContent = q.scenarios.find((s) => s.id === scen)?.desc ?? 'המשעולים שציירתם.';
    renderKpi(); renderTools(); renderBottom(); buildWalkers();
  }
  const dm = (v: number, b: number) => { const x = (v - b) * 60; return Math.abs(x) < 3 ? '<span class="d0">כמו היום</span>' : `<span class="${x < 0 ? 'dg' : 'dr'}">${x < 0 ? '−' : '+'}${fmt(Math.abs(x))} שניות לעומת היום</span>`; };
  function renderKpi() {
    page.kpi.innerHTML = `
      <div class="good"><b>${fmt(res.crossBlock, 1)}</b>דקות הליכה לצד השני של הבלוק<small>ממוצע בין כניסות לבתים בצדדים מנוגדים. ${dm(res.crossBlock, base.crossBlock)}</small></div>
      <div><b>${fmt(res.toBus, 1)}</b>דקות לתחנת האוטובוס הקרובה<small>${dm(res.toBus, base.toBus)}</small></div>
      <div><b>${fmt(res.toPoi, 1)}</b>דקות לדיזנגוף סנטר ולהבימה<small>ממוצע לשני היעדים. ${dm(res.toPoi, base.toPoi)}</small></div>
      <div class="good"><b>${fmt(res.gainers)}</b>מתוך ${fmt(res.doorAnchors.length)} בתים חוסכים דקה או יותר<small>ליעד כלשהו: בית אחר בבלוק, תחנה או מוקד</small></div>`;
  }
  function renderTools() {
    page.tools.innerHTML = `<button id="t-draw" class="${mode === 'draw' ? 'on' : ''}">${mode === 'draw' ? 'לחצו על המפה להוספת נקודות' : 'צייר משעול'}</button>
      ${mode === 'draw' ? `<button id="t-done" class="primary" ${drawing.length < 2 ? 'disabled' : ''}>סיים משעול</button><button id="t-cancel">בטל</button>` : ''}
      <button id="t-iso" class="${mode === 'iso' ? 'on' : ''}">זמני הליכה מנקודה</button>
      ${passages.length ? '<button id="t-clear">מחק את כל המשעולים</button>' : ''}`;
    const on = (id: string, f: () => void) => { const b = page.tools.querySelector<HTMLButtonElement>('#' + id); if (b) b.onclick = f; };
    on('t-draw', () => { mode = mode === 'draw' ? 'view' : 'draw'; drawing = []; renderTools(); });
    on('t-done', finish);
    on('t-cancel', () => { mode = 'view'; drawing = []; renderTools(); });
    on('t-iso', () => { mode = mode === 'iso' ? 'view' : 'iso'; if (mode !== 'iso') iso = null; renderTools(); });
    on('t-clear', () => { passages = []; scen = 'mine'; recompute(); });
  }
  function finish() {
    if (drawing.length >= 2) { passages = [...passages, { pts: drawing }]; scen = 'mine'; }
    drawing = []; mode = 'view'; recompute();
  }
  function renderBottom() {
    const ps = res.wg.passages;
    page.controls.innerHTML = ps.length ? `<h3>המשעולים</h3><div class="tblwrap"><table class="tbl"><tr><th>#</th><th>אורך</th><th>עובר דרך בניינים</th></tr>${ps.map((p, i) => `<tr><td>${i + 1}</td><td>${fmt(p.len)} מ'</td><td>${p.buildings ? `<span class="no">${p.buildings} בניינים: צריך מעבר דרך הבניין</span>` : '<span class="ok">לא, עובר בין הבתים</span>'}</td></tr>`).join('')}</table></div>`
      : '<p class="hint">לחצו "צייר משעול", סמנו נקודה ליד מדרכה אחת, נקודות ביניים בין הבתים ונקודה ליד מדרכה אחרת, ולחצו "סיים". הקצוות נצמדים למדרכה הקרובה.</p>';
    page.bottom.innerHTML = `<h2 style="margin-top:0">מי מרוויח</h2><p>הנקודות על המפה הן הכניסות לבתים שבתוך הבלוק. <b style="color:#2e9e5b">ירוק</b>: הבית חוסך יותר מדקה בדרך לתחנה או למוקדים. <b style="color:#8fb33a">ירוק בהיר</b>: חוסך קצת. אפור: בלי שינוי.</p>`;
  }

  // walkers along quickest routes between entrances and destinations
  let walkers: { poly: ReturnType<typeof mkPoly>; s: number }[] = [];
  function buildWalkers() {
    const G = res.wg.G, D = res.D, da = res.doorAnchors;
    walkers = [];
    let h = 11;
    const rnd = () => { h = (h * 1103515245 + 12345) % 2147483648; return h / 2147483648; };
    for (let k = 0; k < 40; k++) {
      const i = Math.floor(rnd() * da.length), j = Math.floor(rnd() * da.length);
      if (i === j) continue;
      const pts = routePts(G, D, da[i], da[j]);
      const poly = mkPoly(pts);
      if (poly.len > 5) walkers.push({ poly, s: rnd() * poly.len });
    }
  }

  const cv = page.map.cv;
  cv.addEventListener('click', (e) => {
    const r = cv.getBoundingClientRect();
    const w = page.map.toWorld(e.clientX - r.left, e.clientY - r.top);
    if (mode === 'draw') {
      if (!drawing.length) { const a = snap(res.wg.G, w); if (a) { drawing.push(a.p); renderTools(); } return; }
      drawing.push(w); renderTools();
    } else if (mode === 'iso') { iso = { p: w, t: fromPoint(res.wg.G, res.D, w) }; }
  });
  cv.addEventListener('dblclick', () => { if (mode === 'draw') finish(); });

  page.legend.innerHTML = `<span><i style="background:#3559c7"></i>הולך רגל</span><span><s style="background:#e8590c"></s>משעול</span><span><i style="background:#2e9e5b"></i>בית שחוסך דקה+</span><span><s style="background:rgba(46,158,91,.8)"></s>עד 3 דק' (במצב "זמני הליכה")</span><span><s style="background:rgba(240,180,0,.8)"></s>3-5 דק'</span>`;
  page.method.innerHTML = [
    'רשת ההליכה: שתי המדרכות של כל רחוב, מעברי חצייה בכל צומת ולב אברהם. משעול שמצוירים מתחבר למדרכה הקרובה בשני קצותיו.',
    'מהירות הליכה 1.3 מ\' בשנייה. במעבר חצייה מרומזר מוסיפים את ההמתנה הממוצעת לירוק: (מחזור − ירוק)² / (2 × מחזור), כ-14 שניות. במעבר בלי רמזור 2 שניות.',
    'הבתים: כל בניין בתוך הבלוק (מתוך שכבת המבנים העירונית) מקבל כניסה במדרכה הקרובה. יעדים: תחנות האוטובוס, דיזנגוף סנטר, כיכר הבימה, והבתים בצד השני של הבלוק.',
    'הזמנים הם המסלול הקצר ביותר, מחושבים בדיוק בכל שינוי. אין כאן הנחות על כמה אנשים הולכים, רק כמה זמן לוקחת ההליכה.',
    'משעול שעובר דרך בניין מסומן. במציאות זה דורש מעבר בלובי, זיקת הנאה או הריסה.',
  ].map((x) => `<li>${x}</li>`).join('');

  apply('today');
  loop(host, (dt) => {
    const m = page.map, ctx = m.ctx;
    m.drawBase();
    if (iso) {
      const G = res.wg.G;
      for (const e of G.edges) {
        const t = Math.min(iso.t[e.a], iso.t[e.b]) / 60;
        ctx.strokeStyle = t < 3 ? 'rgba(46,158,91,.8)' : t < 5 ? 'rgba(240,180,0,.8)' : 'rgba(150,150,150,.5)';
        ctx.lineWidth = 4 * m.dpr; m.path(e.poly.pts); ctx.stroke();
      }
      m.dot(iso.p[0], iso.p[1], 7 * m.dpr, '#1f5fbf');
    }
    ctx.setLineDash([6 * m.dpr, 4 * m.dpr]);
    for (const p of res.wg.passages) { ctx.strokeStyle = p.buildings ? '#d93a2b' : '#e8590c'; ctx.lineWidth = 4 * m.dpr; m.path(p.pts); ctx.stroke(); }
    if (drawing.length) { ctx.strokeStyle = '#1f5fbf'; ctx.lineWidth = 3 * m.dpr; m.path(drawing); ctx.stroke(); }
    ctx.setLineDash([]);
    for (const p of drawing) m.dot(p[0], p[1], 4 * m.dpr, '#1f5fbf');
    res.doorAnchors.forEach((a, i) => {
      const s = res.perDoor[i] ?? 0;
      m.dot(a.p[0], a.p[1], 3.2 * m.dpr, s >= 60 ? '#2e9e5b' : s >= 15 ? '#8fb33a' : '#9aa0a8');
    });
    for (const w of walkers) { w.s = (w.s + 1.3 * 3 * dt) % w.poly.len; const q = at(w.poly, w.s); m.dot(q.x, q.y, Math.max(1.6 * m.dpr, 0.5 * m.scale), '#3559c7'); }
  });
}
