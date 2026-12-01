// Question 1: how many people can a street move, and how many does it move at peak, given its lanes.
import type { Block, StreetId, StreetSet, Strip } from '../model/block';
import { cloneSet, stripsFor, fits, whyNot, isStreet } from '../model/block';
import { assign, specFromSettings, type Result } from '../model/assign';
import { makePage, tabs, fmt, delta, animate, openPop, closePop, legend, stripSwatch, live, setEmpty } from '../app/page';
import { Life } from '../ui/life';
import { kpiHtml } from '../app/kpi';
import { attachHistory } from '../app/state';
import { C } from '../ui/basemap';
import { vehicle, person, bike, COL, TOK } from '../ui/draw';
import { renderSection } from '../ui/section';
import { at, type At } from '../engine/geom';
import type { LivePanel } from '../ui/livepanel';

interface Q { title: string; intro: string; scenarios: { id: string; name: string; desc: string; set: Partial<Record<StreetId, Partial<StreetSet>>> }[] }

export function mountLanes(host: HTMLElement, B: Block) {
  const q = (B.cfg as unknown as { questions: { lanes: Q } }).questions.lanes;
  const TODAY = B.today, STREETS = B.streets;
  const LRT_ST = STREETS.find((st) => B.cfg.streets[st].lrt);
  let set = cloneSet(TODAY), sel: StreetId = STREETS[0], scen = 'today', carScale = 1, note = '';
  const page = makePage(host, B, q, (seg) => stripsFor(B, set, seg));
  const life = new Life(B, (seg) => stripsFor(B, set, seg));
  life.set = set;
  let base: Result, res: Result;
  let popAt: [number, number] | null = null;

  const apply = (id: string) => {
    scen = id; set = cloneSet(TODAY); note = '';
    const sc = q.scenarios.find((s) => s.id === id);
    if (sc) for (const [st, v] of Object.entries(sc.set)) Object.assign(set[st as StreetId], v);
    recompute(); commit();
  };
  let commit = () => {};
  function recompute() {
    base = assign(B, TODAY, specFromSettings(TODAY), { carScale });
    res = assign(B, set, specFromSettings(set), { carScale, base });
    life.set = set;
    page.map.invalidate();
    life.setResult(res);
    tabs(page.tabs, [...q.scenarios, ...(scen === 'mine' ? [{ id: 'mine', name: 'שלי' }] : [])], scen, apply);
    page.what.textContent = q.scenarios.find((s) => s.id === scen)?.desc ?? 'השינויים שלכם. "היום" מחזיר להתחלה.';
    renderKpi(); renderBelow(); renderLegend(); resetCounter();
    if (popAt && !page.pop.hidden) showPop(sel);
  }
  const changed = () => { scen = 'mine'; recompute(); commit(); };

  function renderKpi() {
    const st = sel, f = res.streets[st], f0 = base.streets[st], name = B.cfg.streets[st].name;
    const busT = res.buses.filter((b) => b.ok);
    const avgBus = busT.length ? busT.reduce((s, b) => s + b.time, 0) / busT.length / 60 : 0;
    const baseBus = base.buses.reduce((s, b) => s + b.time, 0) / base.buses.length / 60;
    const L = LRT_ST ? res.lrt[LRT_ST] : undefined;
    const busGone = res.buses.length - busT.length;
    page.kpi.innerHTML = kpiHtml([
      { icon: 'car', value: fmt(f.road.act), label: `אנשים בשעה בכביש של ${name}`, delta: delta(f.road.act, f0.road.act, true),
        info: `ברכב, באוטובוס, ברכבת ובאופניים. הכביש יכול להעביר עד ${fmt(f.road.cap)} אנשים בשעה${f.road.cap !== f0.road.cap ? ` (היום ${fmt(f0.road.cap)})` : ''}.` },
      { icon: 'walk', value: fmt(f.walk.act), label: 'הולכים בשעה על המדרכות', delta: delta(f.walk.cap, f0.walk.cap, true), bad: f.walk.over,
        info: `מדרכה של ${fmt(f.walk.width, 1)} מ' בכל צד מעבירה בנוחות עד ${fmt(f.walk.cap)} הולכים בשעה.${f.walk.over ? ' עכשיו יש יותר הולכים ממה שהמדרכה מעבירה בנוחות.' : ''}` },
      { icon: 'clock', value: `${fmt(res.meanDelay)} ש'`, label: 'המתנה לרכב בצמתים', delta: delta(res.meanDelay, base.meanDelay, false, ' ש\''),
        info: 'ממוצע לכל המכוניות שנכנסות לאזור, ברמזורים ובצמתים בלי רמזור.' },
      { icon: 'bus', value: busGone ? '—' : `${fmt(avgBus, 1)} דק'`, label: 'לאוטובוס לחצות את האזור', delta: busGone ? `<span class="dchip dr">${busGone} קווים בלי נתיב</span>` : delta(avgBus, baseBus, false, ' דק\'', 1),
        info: 'זמן ממוצע לקווים שעוברים באזור, כולל עצירה בתחנה והמתנה ברמזורים.' },
      ...(L ? [{ icon: 'rail' as const, value: fmt(L.riders.fwd + L.riders.back), label: `נוסעים בשעה ב${L.name}`, bad: L.crowded,
        delta: L.crowded ? '<span class="dchip dr">צפוף: יותר נוסעים ממקומות</span>' : '',
        info: `רכבת כל ${fmt(L.headway)} דקות, ${fmt(L.cap)} מקומות בשעה לכל כיוון. בתחנת ${B.cfg.streets[LRT_ST!].lrt!.station.name} עולים ${fmt(L.on)} ויורדים ${fmt(L.off)} בשעה.` }] : []),
    ]);
  }

  function renderBelow() {
    const c = B.cfg.streets[sel];
    // the streets to choose from, in the inspector while nothing is being edited
    setEmpty(page, `<h3>הרחובות</h3><p class="insp-hint">בחרו רחוב, כאן או במפה, כדי לשנות את הנתיבים שלו.</p><ul class="ilist">${STREETS.map((st) => {
      const f = res.streets[st], changedSt = JSON.stringify(set[st]) !== JSON.stringify(TODAY[st]);
      return `<li><button data-st="${st}" class="${st === sel ? 'cur' : ''}"><span class="nm">${B.cfg.streets[st].name}${changedSt ? ' <span class="tag">· שונה</span>' : ''}</span><span class="tag">${fmt(f.road.act)} מתוך ${fmt(f.road.cap)}</span>
        <span class="bar" aria-hidden="true"><i style="width:${Math.min(100, (f.road.act / Math.max(1, f.road.cap)) * 100)}%"></i></span></button></li>`;
    }).join('')}</ul><p class="muted small" style="margin-top:8px">אנשים בשעה בכביש, מתוך כמה שהכביש יכול להעביר.</p>`,
    (el) => el.querySelectorAll<HTMLButtonElement>('[data-st]').forEach((b) => (b.onclick = () => select(b.dataset.st as StreetId))));
    page.below.innerHTML = `<div class="xs-panel"><h3>החתך של ${c.name}</h3><p class="muted small">גררו רצועה הצידה כדי להזיז אותה, או את הידית בקצה שלה כדי לשנות רוחב. המדרכה מקבלת את מה שנשאר.</p><div id="xs"></div></div>`;
    drawSection();
  }
  function drawSection() {
    const el = page.below.querySelector<HTMLElement>('#xs');
    if (!el) return;
    const c = B.cfg.streets[sel];
    renderSection(el, c, set[sel], res.streets[sel], {
      platform: !!set[sel].lrt,
      onChange: (layout: Strip[], final: boolean) => {
        set[sel].layout = layout;
        if (final) { changed(); return; }
        page.map.invalidate(); life.refresh();
      },
    });
  }
  function select(st: StreetId, at2?: [number, number]) {
    sel = st;
    const seg = B.bySt[st][Math.floor(B.bySt[st].length / 2)], q2 = at(seg.poly, seg.len / 2);
    popAt = at2 ?? [page.map.X(q2.x) / page.map.dpr, page.map.Y(q2.y) / page.map.dpr];
    showPop(st); renderKpi(); renderBelow(); resetCounter();
  }

  function showPop(st: StreetId) {
    const c = B.cfg.streets[st], s = set[st];
    const ok = (patch: Partial<StreetSet>) => fits(c, { ...s, ...patch });
    const why = (patch: Partial<StreetSet>) => whyNot(c, { ...s, ...patch });
    const btn = (k: string, d: number, dis: boolean, title = '') => `<button data-k="${k}" data-d="${d}" ${dis ? `disabled title="${title}"` : ''}>${d > 0 ? '+' : '−'}</button>`;
    const row = (d: 'fwd' | 'back') => {
      const n = s[d], bk = d === 'fwd' ? 'busFwd' : 'busBack', on = s[bk];
      return `<div class="prow"><span class="pl">${d === 'fwd' ? '↑' : '↓'} ${d === 'fwd' ? c.fwd : c.back}</span>
        <span class="step">רכב ${btn(d, -1, n <= 0)}<b>${n}</b>${btn(d, 1, n >= 2 || !ok({ [d]: n + 1 }), why({ [d]: n + 1 }))}</span>
        <label class="chk"><input type="checkbox" data-b="${bk}" ${on ? 'checked' : ''} ${!on && !ok({ [bk]: true }) ? `disabled title="${why({ [bk]: true })}"` : ''}> נת"צ</label></div>`;
    };
    const L = c.lrt;
    openPop(page, popAt![0], popAt![1], `<h3>${c.name}</h3><p class="muted small" style="margin:-4px 0 6px">↑ ${c.fwd} · ↓ ${c.back}</p>
      ${row('fwd')}${row('back')}
      <div class="prow"><label class="chk"><input type="checkbox" data-b="bike" ${s.bike ? 'checked' : ''} ${!s.bike && !ok({ bike: true }) ? `disabled title="${why({ bike: true })}"` : ''}> שביל אופניים</label>
        <span class="step">חניה ${btn('parking', -1, s.parking <= 0)}<b>${['אין', 'צד אחד', 'שני צדדים'][s.parking]}</b>${btn('parking', 1, s.parking >= 2 || !ok({ parking: s.parking + 1 }), why({ parking: s.parking + 1 }))}</span></div>
      ${L ? `<div class="prow lrt"><label class="chk"><input type="checkbox" id="lrt" ${s.lrt ? 'checked' : ''}> רכבת קלה (${L.name})</label>
        ${s.lrt ? `<label class="mini rail">רכבת כל <input type="range" id="hw" min="${L.headways[0]}" max="${L.headways[1]}" step="1" value="${s.lrtHeadway ?? L.headway}"><b id="hwv">${s.lrtHeadway ?? L.headway}</b> דק'</label>` : ''}</div>` : ''}
      ${note ? `<p class="warn small">${note}</p>` : ''}
      <div class="prow"><button id="reset-st" ${JSON.stringify(s) === JSON.stringify(TODAY[st]) ? 'disabled' : ''}>↺ החזרה למצב היום</button></div>
      <p class="muted small">החתך המלא, עם הרוחבות והמספרים, מתחת למפה.</p>`);
    page.pop.querySelector<HTMLButtonElement>('#reset-st')!.onclick = () => { set[st] = JSON.parse(JSON.stringify(TODAY[st])); note = ''; changed(); };
    page.pop.querySelectorAll<HTMLButtonElement>('button[data-k]').forEach((b) => (b.onclick = () => { const k = b.dataset.k as 'fwd' | 'back' | 'parking'; s[k] = Math.max(0, Math.min(2, s[k] + +b.dataset.d!)); note = ''; changed(); }));
    page.pop.querySelectorAll<HTMLInputElement>('input[data-b]').forEach((i) => (i.onchange = () => { (s[i.dataset.b as 'bike'] as boolean) = i.checked; note = ''; changed(); }));
    const lrt = page.pop.querySelector<HTMLInputElement>('#lrt');
    if (lrt) lrt.onchange = () => {
      s.lrt = lrt.checked; note = '';
      if (s.lrt) {
        // make room for the tracks and the platform: parking first, then bus lanes, then extra lanes
        const gone: string[] = [];
        const steps: [() => boolean, () => void, string][] = [
          [() => s.parking > 0, () => { s.parking--; }, 'חניה'],
          [() => s.busBack, () => { s.busBack = false; }, 'נת"צ'],
          [() => s.busFwd, () => { s.busFwd = false; }, 'נת"צ'],
          [() => s.fwd + s.back > 1 && s.back > 0, () => { s.back--; }, 'נתיב רכב'],
          [() => s.fwd > 1, () => { s.fwd--; }, 'נתיב רכב'],
          [() => s.bike, () => { s.bike = false; }, 'שביל אופניים'],
        ];
        for (const [can, act, what] of steps) { if (fits(c, s)) break; while (can() && !fits(c, s)) { act(); if (!gone.includes(what)) gone.push(what); } }
        if (gone.length) note = `כדי לפנות מקום למסילות ולרציף הוסרו: ${gone.join(', ')}.`;
      }
      changed();
    };
    const hw = page.pop.querySelector<HTMLInputElement>('#hw');
    if (hw) { hw.oninput = () => { page.pop.querySelector('#hwv')!.textContent = hw.value; }; hw.onchange = () => { s.lrtHeadway = +hw.value; changed(); }; }
  }

  // map: click a street to edit it
  const cv = page.map.cv;
  cv.addEventListener('click', (e) => {
    const r = cv.getBoundingClientRect();
    const seg = page.map.hitSeg(e.clientX - r.left, e.clientY - r.top, (s) => isStreet(s));
    if (!seg) { popAt = null; closePop(page); return; }
    select(seg.street as StreetId, [e.clientX - r.left, e.clientY - r.top]);
  });
  page.hover = (w, px, py) => {
    const seg = page.map.hitSeg(px, py, (s) => isStreet(s));
    void w;
    if (!seg) return null;
    const f = res.streets[seg.street];
    return { html: `<b>${B.cfg.streets[seg.street].name}</b>: ${fmt(f.road.act)} אנשים בשעה בכביש, ${fmt(f.walk.act)} על המדרכות. לחצו לשינוי.`, cursor: 'pointer' };
  };
  page.ctx.textContent = 'לחצו על רחוב כדי לשנות את הנתיבים שלו. הקו המקווקו על הרחוב הנבחר סופר את מי שעובר.';
  const cs = document.createElement('label');
  cs.className = 'mini car'; cs.title = 'כמות התנועה שנכנסת לאזור, ביחס להנחה של שעת השיא';
  cs.innerHTML = `תנועה <input type="range" min="0.6" max="1.4" step="0.05" value="1"><b>100%</b>`;
  const csI = cs.querySelector('input')!;
  csI.oninput = () => { cs.querySelector('b')!.textContent = `${Math.round(+csI.value * 100)}%`; };
  csI.onchange = () => { carScale = +csI.value; life.carScale = carScale; recompute(); commit(); };
  page.tools.appendChild(cs);

  function renderLegend() {
    const lrtOn = LRT_ST && set[LRT_ST].lrt;
    legend(page, [
      { label: 'רכב', draw: (c, w, h, k) => vehicle(c, w * 0.8, h / 2, 0, 4.5, 1.9, k, COL.car[0]) },
      { label: 'אוטובוס', draw: (c, w, h, k) => vehicle(c, w * 0.95, h / 2, 0, 6.5, 2.4, k, COL.bus, 'bus') },
      ...(lrtOn ? [{ label: 'רכבת קלה', draw: (c: CanvasRenderingContext2D, w: number, h: number, k: number) => vehicle(c, w * 0.95, h / 2, 0, 6.5, 2.5, k, COL.tram, 'tram') }] : []),
      { label: 'אופניים', draw: (c, w, h, k) => bike(c, w * 0.7, h / 2, 0, k * 1.6) },
      { label: 'הולך רגל', draw: (c, w, h) => person(c, w / 2, h / 2, h * 0.18, COL.ped) },
      { label: 'נת"צ', draw: stripSwatch(C.bus) },
      { label: 'שביל אופניים', draw: stripSwatch(C.bike) },
      ...(LRT_ST ? [{ label: lrtOn ? 'מסילה ורציף' : 'תחנה מתוכננת', draw: lrtOn ? stripSwatch(C.lrt) : (c: CanvasRenderingContext2D, w: number, h: number) => { c.fillStyle = COL.tram; c.beginPath(); c.arc(w / 2, h / 2, h * 0.32, 0, Math.PI * 2); c.fill(); } }] : []),
      { label: 'עצים', draw: stripSwatch(C.planting) },
      { label: 'רמזור', draw: (c, w, h) => { c.fillStyle = TOK.bad; c.fillRect(w * 0.3, h * 0.2, w * 0.12, h * 0.6); c.fillStyle = TOK.good; c.fillRect(w * 0.58, h * 0.2, w * 0.12, h * 0.6); } },
    ]);
  }

  // ---------- screenline counter on the selected street (illustration) ----------
  let line: { p: At; half: number } | null = null, counted: { t: number; k: string }[] = [], startT = 0;
  const last = new WeakMap<object, number>();
  let panel: LivePanel | null = null;
  function resetCounter() {
    const segs = B.bySt[sel], seg = segs[Math.floor(segs.length / 2)];
    const ss = stripsFor(B, set, seg);
    line = { p: at(seg.poly, seg.len / 2), half: ss.reduce((a, x) => a + x.width, 0) / 2 };
    counted = []; startT = page.sim.t || 1e-6;
    const lrtOn = !!set[sel].lrt;
    const f = res.streets[sel], L = LRT_ST ? res.lrt[LRT_ST] : undefined;
    panel = live(page, [
      { key: 'car', label: 'מכוניות בשעה', color: COL.car[0], plot: true, warm: true, ref: f.cars },
      { key: 'bus', label: 'אוטובוסים בשעה', color: COL.bus, warm: true, ref: f.buses },
      ...(lrtOn && L ? [{ key: 'tram', label: 'רכבות בשעה', color: COL.tram, warm: true, ref: L.perHour * 2 }] : []),
      { key: 'bike', label: 'אופניים בשעה', color: COL.bike, plot: true, warm: true, ref: f.bikes },
      { key: 'queue', label: 'עומדים בתור עכשיו', color: TOK.park },
    ], `נספרים על הקו המקווקו ב${B.cfg.streets[sel].name} ומוכפלים לשעה. הקו המקווקו בגרף הוא הערך במודל.`);
  }
  function count(simT: number) {
    if (!line) return;
    const { p, half } = line;
    const side = (x: number, y: number) => { const dx = x - p.x, dy = y - p.y; if (Math.abs(-dx * p.dy + dy * p.dx) > half + 1) return NaN; return dx * p.dx + dy * p.dy; };
    const see = (o: object, x: number, y: number, k: string) => {
      const d = side(x, y), d0 = last.get(o);
      last.set(o, d);
      if (d0 !== undefined && !isNaN(d) && !isNaN(d0) && Math.sign(d) !== Math.sign(d0)) counted.push({ t: simT, k });
    };
    for (const v of life.traffic.vehs) { const q2 = at(v.legs[v.i].poly, v.s); see(v, q2.x, q2.y, v.kind); }
    for (const r of life.riders.rs) { const q2 = at(r.poly, r.s); see(r, q2.x, q2.y, 'bike'); }
  }
  function rates(simT: number) {
    const W0 = 10 * 60;
    counted = counted.filter((c) => c.t > simT - W0);
    const span = Math.max(60, Math.min(W0, simT - startT));
    const n = (k: string) => (counted.filter((c) => c.k === k).length * 3600) / span;
    return { car: n('car'), bus: n('bus'), tram: n('tram'), bike: n('bike'), queue: life.traffic.queued() };
  }

  page.method.innerHTML = [
    'קיבולת, כמה אנשים בשעה רצועה יכולה להעביר:',
    '• נתיב רכב: 1,800 מכוניות לשעת ירוק, כפול חלק הירוק ברמזור הקובע, כפול 1.25 נוסעים. נתיב צר מ-3.2 מ\' מעביר מעט פחות (מקדם רוחב הנתיב של HCM), ורחב קצת יותר.',
    '• נת"צ: 80 אוטובוסים בשעה כפול 60 נוסעים. נת"צ ליד חניה מאט את האוטובוס ב-7% (רכבים שנכנסים לחניה ויוצאים ממנה).',
    '• שביל אופניים: 2,000 לכיוון.',
    '• מדרכה: 33 הולכים לדקה לכל מטר רוחב נקי, הסף של רמת שירות C ב-HCM.',
    ...(LRT_ST ? [(() => { const L = B.cfg.streets[LRT_ST].lrt!; return `• רכבת קלה (${L.name}): ${fmt(L.vehCap)} מקומות ברכבת, כפול מספר הרכבות בשעה. במרווח של ${L.headway} דקות עוברים ${fmt(L.load.fwd)} נוסעים צפונה ו-${fmt(L.load.back)} דרומה (הנחה). כשהמרווח גדל, ההמתנה הממוצעת (חצי מהמרווח) גדלה ופחות נוסעים בוחרים ברכבת: גמישות ${L.elasticity}. העולים והיורדים בתחנת ${L.station.name} (מיקום התחנה משכבת התחנות של העירייה) הולכים על המדרכות של בן יהודה וגורדון. הרכבת מקבלת עדיפות ברמזורים.`; })()] : []),
    'המספרים האלה דומים להשוואת "אנשים לנתיב" של NACTO.',
    'בפועל: כמה מכוניות עוברות לפי מודל התנועה (שיווי משקל, רמזורים לפי Webster, המתנה לפי HCM), נוסעי הקווים שעוברים ברחוב ומגיבים לזמן הנסיעה, אופניים והולכי רגל לפי הנחה לשעת שיא.',
    'החתך: הסדר של הרצועות משפיע בעיקר על המראה, חוץ מנת"צ ליד חניה. הרוחב משפיע על הקיבולת של נתיב הרכב ועל רוחב המדרכה.',
    'עצים קיימים (שכבת חופות העצים של העירייה, 2024): בצד רחוב שיש בו שורת עצים נשארת רצועת שתילה של 1.5 מ\', ואי אפשר לתת אותה לנתיב.',
    `כשהנסיעה ברכב מתארכת חלק מהנהגים מוותרים (גמישות ${B.cfg.assumptions.elasticity}). הרכבים על המפה והספירה על הקו הם הדמיה.`,
  ].map((x) => `<li>${x}</li>`).join('');

  apply('today');
  commit = attachHistory(page, {
    get: () => ({ scen, set, carScale }),
    set: (s: { scen: string; set: typeof set; carScale: number }) => {
      scen = s.scen; set = s.set; carScale = s.carScale; life.carScale = carScale; note = '';
      csI.value = String(carScale); cs.querySelector('b')!.textContent = `${Math.round(carScale * 100)}%`;
      recompute();
    },
    today: () => { carScale = 1; life.carScale = 1; csI.value = '1'; cs.querySelector('b')!.textContent = '100%'; apply('today'); },
    isToday: () => scen === 'today' && carScale === 1 && JSON.stringify(set) === JSON.stringify(TODAY),
  });
  life.warm(45);
  animate(page, (dt) => { life.step(dt); count(page.sim.t); }, () => {
    const m = page.map, c = m.ctx;
    m.drawBase();
    m.halo(B.bySt[sel], 'rgba(17,18,20,.16)');
    life.draw(m);
    life.drawSignals(m);
    if (line) {
      const { p, half } = line;
      c.strokeStyle = '#111214'; c.lineWidth = 3 * m.dpr; c.setLineDash([5 * m.dpr, 3 * m.dpr]);
      c.beginPath(); c.moveTo(m.X(p.x - p.dy * half), m.Y(p.y + p.dx * half)); c.lineTo(m.X(p.x + p.dy * half), m.Y(p.y - p.dx * half)); c.stroke(); c.setLineDash([]);
    }
    panel?.update(page.sim.t, rates(page.sim.t));
  });
}
