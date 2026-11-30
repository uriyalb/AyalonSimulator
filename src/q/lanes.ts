// Question 1: how many people can a street move, and how many does it move at peak, given its lanes.
import type { Block, StreetId, StreetSet, Strip } from '../model/block';
import { cloneSet, stripsFor, sidewalk, fits, whyNot, isStreet, strips as stripsOfSet } from '../model/block';
import { assign, specFromSettings, type Result, type StreetFlows } from '../model/assign';
import { makePage, tabs, fmt, delta, loop, openPop, closePop } from '../app/page';
import { Life } from '../ui/life';
import { C } from '../ui/basemap';
import { at } from '../engine/geom';

interface Q { title: string; intro: string; scenarios: { id: string; name: string; desc: string; set: Partial<Record<StreetId, Partial<StreetSet>>> }[] }

export function mountLanes(host: HTMLElement, B: Block) {
  const q = (B.cfg as unknown as { questions: { lanes: Q } }).questions.lanes;
  const TODAY = B.today, STREETS = B.streets;
  let set = cloneSet(TODAY), sel: StreetId | null = null, scen = 'today', carScale = 1;
  const page = makePage(host, B, q, (seg) => stripsFor(B, set, seg));
  const life = new Life(B, (seg) => stripsFor(B, set, seg));
  let base: Result, res: Result;
  let popAt: [number, number] = [0, 0];

  const apply = (id: string) => {
    scen = id; set = cloneSet(TODAY);
    const sc = q.scenarios.find((s) => s.id === id);
    if (sc) for (const [st, v] of Object.entries(sc.set)) Object.assign(set[st as StreetId], v);
    recompute();
  };
  function recompute() {
    base = assign(B, TODAY, specFromSettings(TODAY), { carScale });
    res = assign(B, set, specFromSettings(set), { carScale, base });
    page.map.invalidate();
    life.setResult(res);
    tabs(page.tabs, [...q.scenarios, ...(scen === 'mine' ? [{ id: 'mine', name: 'שלי' }] : [])], scen, apply);
    page.what.textContent = q.scenarios.find((s) => s.id === scen)?.desc ?? 'השינויים שלכם. "היום" מחזיר להתחלה.';
    renderKpi(); renderTiles();
    if (sel && !page.pop.hidden) showPop(sel);
  }
  const changed = () => { scen = 'mine'; recompute(); };

  function renderKpi() {
    const st = sel ?? STREETS[0], f = res.streets[st], f0 = base.streets[st], name = B.cfg.streets[st].name;
    const busT = res.buses.filter((b) => b.ok);
    const avgBus = busT.length ? busT.reduce((s, b) => s + b.time, 0) / busT.length / 60 : 0;
    const baseBus = base.buses.reduce((s, b) => s + b.time, 0) / base.buses.length / 60;
    page.kpi.innerHTML = `
      <div class="good"><b>${fmt(f.road.act)}</b>אנשים בשעה בכביש של ${name}<small>ברכב, באוטובוס ובאופניים, מתוך ${fmt(f.road.cap)} שהכביש יכול להעביר. ${delta(f.road.cap, f0.road.cap, true)}</small></div>
      <div class="${f.walk.over ? 'bad' : ''}"><b>${fmt(f.walk.act)}</b>הולכים בשעה על המדרכות<small>מדרכה ${fmt(f.walk.width, 1)} מ', יכולה להעביר ${fmt(f.walk.cap)} בנוחות. ${delta(f.walk.cap, f0.walk.cap, true)}</small></div>
      <div><b>${fmt(res.meanDelay)}</b>שניות המתנה לרכב בצמתים<small>${delta(res.meanDelay, base.meanDelay, false, ' ש\'')}</small></div>
      <div><b>${busT.length < res.buses.length ? '—' : fmt(avgBus, 1)}</b>דקות לאוטובוס לחצות את האזור<small>${busT.length < res.buses.length ? `<span class="dr">${res.buses.length - busT.length} קווים בלי נתיב בכיוון שלהם</span>` : delta(avgBus, baseBus, false, ' דק\'', 1)}</small></div>`;
  }

  function renderTiles() {
    page.below.innerHTML = `<div class="tiles5">${STREETS.map((st) => {
      const f = res.streets[st];
      return `<button class="t5 ${st === sel ? 'on' : ''}" data-st="${st}"><span class="n">${B.cfg.streets[st].name}</span>
        <span class="cap"><i style="width:${Math.min(100, (f.road.act / f.road.cap) * 100)}%"></i></span>
        <span class="v"><b>${fmt(f.road.act)}</b> מתוך ${fmt(f.road.cap)}</span></button>`;
    }).join('')}</div><p class="muted small">אנשים בשעה בכביש (רכב, אוטובוס ואופניים): כמה עוברים בשעת שיא מתוך כמה שהכביש יכול להעביר. לחצו על רחוב, כאן או במפה, כדי לשנות אותו.</p>`;
    page.below.querySelectorAll<HTMLButtonElement>('[data-st]').forEach((b) => (b.onclick = () => {
      const st = b.dataset.st as StreetId, seg = B.bySt[st][Math.floor(B.bySt[st].length / 2)], q2 = at(seg.poly, seg.len / 2);
      sel = st; popAt = [page.map.X(q2.x) / page.map.dpr, page.map.Y(q2.y) / page.map.dpr];
      showPop(st); renderKpi(); renderTiles();
    }));
  }

  function showPop(st: StreetId) {
    const c = B.cfg.streets[st], s = set[st], f = res.streets[st];
    const ok = (patch: Partial<StreetSet>) => fits(c, { ...s, ...patch });
    const why = (patch: Partial<StreetSet>) => whyNot(c, { ...s, ...patch });
    const btn = (k: string, d: number, dis: boolean, title = '') => `<button data-k="${k}" data-d="${d}" ${dis ? `disabled title="${title}"` : ''}>${d > 0 ? '+' : '−'}</button>`;
    const row = (d: 'fwd' | 'back') => {
      const n = s[d], bk = d === 'fwd' ? 'busFwd' : 'busBack', on = s[bk];
      return `<div class="prow"><span class="pl">${d === 'fwd' ? '↑' : '↓'} ${d === 'fwd' ? c.fwd : c.back}</span>
        <span class="step">רכב ${btn(d, -1, n <= 0)}<b>${n}</b>${btn(d, 1, n >= 2 || !ok({ [d]: n + 1 }), why({ [d]: n + 1 }))}</span>
        <label class="chk"><input type="checkbox" data-b="${bk}" ${on ? 'checked' : ''} ${!on && !ok({ [bk]: true }) ? `disabled title="${why({ [bk]: true })}"` : ''}> נת"צ</label></div>`;
    };
    openPop(page, popAt[0], popAt[1], `<h3>${c.name}</h3>
      ${row('fwd')}${row('back')}
      <div class="prow"><label class="chk"><input type="checkbox" data-b="bike" ${s.bike ? 'checked' : ''} ${!s.bike && !ok({ bike: true }) ? `disabled title="${why({ bike: true })}"` : ''}> שביל אופניים</label>
        <span class="step">חניה ${btn('parking', -1, s.parking <= 0)}<b>${['אין', 'צד אחד', 'שני צדדים'][s.parking]}</b>${btn('parking', 1, s.parking >= 2 || !ok({ parking: s.parking + 1 }), why({ parking: s.parking + 1 }))}</span></div>
      ${xsSvg(stripsOfSet(c, s), f)}
      <p class="muted small">מדרכה ${fmt(sidewalk(c, s), 1)} מ' בכל צד${c.trees?.left || c.trees?.right ? ', ולידה רצועת העצים הקיימת (נשארת)' : ''}. מתחת לכל רצועה: כמה אנשים בשעה היא יכולה להעביר, וכמה עוברים בה בשעת שיא.</p>`);
    page.pop.querySelectorAll<HTMLButtonElement>('button[data-k]').forEach((b) => (b.onclick = () => { const k = b.dataset.k as 'fwd' | 'back' | 'parking'; s[k] = Math.max(0, Math.min(2, s[k] + +b.dataset.d!)); changed(); }));
    page.pop.querySelectorAll<HTMLInputElement>('input[data-b]').forEach((i) => (i.onchange = () => { (s[i.dataset.b as 'bike'] as boolean) = i.checked; changed(); }));
  }

  // map: click a street to edit it
  const cv = page.map.cv;
  cv.addEventListener('click', (e) => {
    const r = cv.getBoundingClientRect();
    const seg = page.map.hitSeg(e.clientX - r.left, e.clientY - r.top, (s) => isStreet(s));
    if (!seg) { sel = null; closePop(page); renderKpi(); renderTiles(); return; }
    sel = seg.street as StreetId; popAt = [e.clientX - r.left, e.clientY - r.top];
    showPop(sel); renderKpi(); renderTiles();
  });
  page.tools.innerHTML = `<span class="hint-chip">לחצו על רחוב כדי לשנות אותו</span>
    <label class="mini">תנועה <input type="range" id="cs" min="0.6" max="1.4" step="0.05" value="1"><b id="csv">100%</b></label>`;
  const cs = page.tools.querySelector<HTMLInputElement>('#cs')!;
  cs.oninput = () => { page.tools.querySelector('#csv')!.textContent = `${Math.round(+cs.value * 100)}%`; };
  cs.onchange = () => { carScale = +cs.value; life.carScale = carScale; recompute(); };
  page.legend.innerHTML = `<span><i style="background:#2b2f36"></i>רכב</span><span><i style="background:#d93a2b"></i>אוטובוס</span><span><i style="background:#1f8a4c"></i>אופניים</span><span><i style="background:#3559c7"></i>הולך רגל</span><span><s style="background:${C.bus}"></s>נת"צ</span><span><s style="background:${C.planting}"></s>עצים</span>`;
  page.method.innerHTML = [
    'קיבולת, כמה אנשים בשעה רצועה יכולה להעביר:',
    '• נתיב רכב: 1,800 מכוניות לשעת ירוק, כפול חלק הירוק ברמזור הקובע, כפול 1.25 נוסעים.',
    '• נת"צ: 80 אוטובוסים בשעה כפול 60 נוסעים.',
    '• שביל אופניים: 2,000 לכיוון.',
    '• מדרכה: 33 הולכים לדקה לכל מטר רוחב נקי, הסף של רמת שירות C ב-HCM.',
    'המספרים האלה דומים להשוואת "אנשים לנתיב" של NACTO.',
    'בפועל: כמה מכוניות עוברות לפי מודל התנועה (שיווי משקל, רמזורים לפי Webster, המתנה לפי HCM), נוסעי הקווים שעוברים ברחוב ומגיבים לזמן הנסיעה, אופניים והולכי רגל לפי הנחה לשעת שיא.',
    'עצים קיימים (שכבת חופות העצים של העירייה, 2024): בצד רחוב שיש בו שורת עצים נשארת רצועת שתילה של 1.5 מ\', ואי אפשר לתת אותה לנתיב.',
    `כשהנסיעה ברכב מתארכת חלק מהנהגים מוותרים (גמישות ${B.cfg.assumptions.elasticity}). מכוניות, אוטובוסים, אופניים והולכים על המפה הם המחשה בלבד.`,
  ].map((x) => `<li>${x}</li>`).join('');

  apply('today');
  life.warm(45);
  loop(host, (dt) => {
    life.step(dt * 1.5);
    page.map.drawBase();
    if (sel) for (const seg of B.bySt[sel]) page.map.outline(seg, 'rgba(31,95,191,.9)');
    life.draw(page.map);
  });
}

/** Cross-section with capacity / actual people per hour under each strip. */
export function xsSvg(ss: Strip[], f?: StreetFlows): string {
  const tot = ss.reduce((a, s) => a + s.width, 0), W = 640, k = W / tot;
  const NAMES: Record<string, string> = { sidewalk: 'מדרכה', lane: 'רכב', bus: 'נת"צ', bike: 'אופניים', parking: 'חניה', median: 'שדרה', planting: 'עצים' };
  const sideIdx = [0, ss.length - 1];
  const label = (s: Strip, i: number): [number, number] | null => {
    if (!f) return null;
    if (s.kind === 'sidewalk' && sideIdx.includes(i)) return [f.walk.cap / 2, f.walk.act / 2];
    if (s.kind === 'lane' && s.dir && s.dir !== 'both') { const d = f.dir[s.dir]; const n = Math.max(1, d.lanes); return [d.car.cap / n, (d.car.act + (d.busLane ? 0 : d.bus.act)) / n]; }
    if (s.kind === 'bus' && s.dir && s.dir !== 'both') { const d = f.dir[s.dir]; return [d.bus.cap, d.bus.act]; }
    if (s.kind === 'bike') return [f.dir.fwd.bike.cap + f.dir.back.bike.cap, f.dir.fwd.bike.act + f.dir.back.bike.act];
    return null;
  };
  let x = 0;
  const parts = ss.map((s, i) => {
    const cx = (x + s.width / 2) * k, lb = label(s, i), tall = s.kind === 'sidewalk' || s.kind === 'median' || s.kind === 'planting';
    const r = `<g><rect x="${x * k}" y="${tall ? 26 : 34}" width="${Math.max(1, s.width * k - 1)}" height="${tall ? 56 : 48}" fill="${(C as Record<string, string>)[s.kind]}" stroke="#9aa0a8"/>
      <text x="${cx}" y="18" class="xs-lbl" text-anchor="middle">${s.width * k > 34 ? NAMES[s.kind] : ''}</text>
      ${s.dir ? `<text x="${cx}" y="64" class="xs-arrow" text-anchor="middle">${s.dir === 'both' ? '⇅' : s.dir === 'fwd' ? '↑' : '↓'}</text>` : ''}
      <text x="${cx}" y="98" class="xs-w" text-anchor="middle">${s.width.toFixed(1)} מ'</text>
      ${lb && s.width * k > 30 ? `<text x="${cx}" y="116" class="xs-cap" text-anchor="middle">${Math.round(lb[0]).toLocaleString('he-IL')}</text><text x="${cx}" y="132" class="xs-act" text-anchor="middle">${Math.round(lb[1]).toLocaleString('he-IL')}</text>` : ''}</g>`;
    x += s.width;
    return r;
  });
  return `<svg class="xs-svg" viewBox="0 0 ${W} 138" direction="ltr">${parts.join('')}</svg>${f ? '<div class="xs-key"><span class="c">קיבולת</span> / <span class="a">בפועל</span> (אנשים בשעה)</div>' : ''}`;
}
