// Question 1: how many people does each street move, given its lanes.
import { mkPoly, offset, reverse } from '../engine/geom';
import type { Block, StreetId, StreetSet, Seg } from '../model/block';
import { STREETS, TODAY, cloneSet, stripsFor, sidewalk, fits, stripOffsets, strips as stripsOfSet } from '../model/block';
import { assign, specFromSettings, type Result, type Arc } from '../model/assign';
import { makePage, tabs, fmt, delta, los, loop } from '../app/page';
import { Agents, type Stream } from '../ui/particles';
import { C } from '../ui/basemap';

interface Q { title: string; intro: string; scenarios: { id: string; name: string; desc: string; set: Partial<Record<StreetId, Partial<StreetSet>>> }[] }

export function mountLanes(host: HTMLElement, B: Block) {
  const q = (B.cfg as unknown as { questions: { lanes: Q } }).questions.lanes;
  let set = cloneSet(TODAY), sel: StreetId = 'diz', scen = 'today', carScale = 1;
  const page = makePage(host, B, q, (seg) => stripsFor(B, set, seg));
  const agents = new Agents();
  let base: Result, res: Result;

  const apply = (id: string) => {
    scen = id;
    set = cloneSet(TODAY);
    const sc = q.scenarios.find((s) => s.id === id);
    if (sc) for (const [st, v] of Object.entries(sc.set)) Object.assign(set[st as StreetId], v);
    recompute();
  };
  function recompute() {
    base = assign(B, TODAY, specFromSettings(TODAY), { carScale });
    res = assign(B, set, specFromSettings(set), { carScale, base });
    page.map.invalidate();
    tabs(page.tabs, [...q.scenarios, ...(scen === 'mine' ? [{ id: 'mine', name: 'שלי' }] : [])], scen, apply);
    page.what.textContent = q.scenarios.find((s) => s.id === scen)?.desc ?? 'השינויים שלכם. לחצו על "היום" כדי להתחיל מחדש.';
    renderKpi(); renderControls(); renderBottom(); buildAgents();
  }
  const changed = () => { scen = 'mine'; recompute(); };

  function renderKpi() {
    const busT = res.buses.filter((b) => b.ok);
    const avgBus = busT.length ? busT.reduce((s, b) => s + b.time, 0) / busT.length / 60 : 0;
    const baseBus = base.buses.reduce((s, b) => s + b.time, 0) / base.buses.length / 60;
    const worst = [...res.corners].sort((a, b) => b.delay - a.delay)[0];
    const walkWorst = STREETS.map((st) => ({ st, ...res.streets[st] })).sort((a, b) => 'ABCDEF'.indexOf(b.walkLos) - 'ABCDEF'.indexOf(a.walkLos) || a.walk - b.walk)[0];
    page.kpi.innerHTML = `
      <div class="good"><b>${fmt(res.totalPeople)}</b>אנשים בשעה בחמשת הרחובות<small>${delta(res.totalPeople, base.totalPeople, true)}</small></div>
      <div><b>${fmt(res.meanDelay)}</b>שניות המתנה לרכב בצמתים<small>${delta(res.meanDelay, base.meanDelay, false, ' ש\'')}</small></div>
      <div><b>${busT.length < res.buses.length ? '—' : fmt(avgBus, 1)}</b>דקות לקו אוטובוס שחוצה את האזור<small>${busT.length < res.buses.length ? `<span class="dr">${res.buses.length - busT.length} קווים בלי נתיב בכיוון שלהם</span>` : delta(avgBus, baseBus, false, ' דק\'', 1)}</small></div>
      <div class="${'EF'.includes(worst.los) ? 'bad' : ''}"><b>${los(worst.los)}</b>הצומת העמוס ביותר<small>${worst.name}: ${fmt(worst.delay)} ש' לרכב</small></div>
      ${res.unserved > 5 ? `<div class="bad"><b>${fmt(res.unserved)}</b>מכוניות בשעה בלי דרך<small>צריכות להקיף מחוץ לאזור</small></div>` : ''}
      <div class="${'DEF'.includes(walkWorst.walkLos) ? 'bad' : ''}"><b>${fmt(walkWorst.walk, 1)} מ'</b>המדרכה הצרה ביותר<small>${B.cfg.streets[walkWorst.st].name}, רמת שירות ${walkWorst.walkLos}</small></div>`;
  }

  function stepper(label: string, v: number, ok: (n: number) => boolean, on: (n: number) => void) {
    return { html: `<span class="step"><span>${label}</span><button data-d="-1" ${v <= 0 || !ok(v - 1) ? 'disabled' : ''}>−</button><b>${v}</b><button data-d="1" ${v >= 2 || !ok(v + 1) ? 'disabled' : ''}>+</button></span>`, on };
  }

  function renderControls() {
    const c = B.cfg.streets[sel], s = set[sel];
    const tryIt = (patch: Partial<StreetSet>) => fits(c, { ...s, ...patch });
    const sw = sidewalk(c, s);
    page.controls.innerHTML = `
      <div class="streets">${STREETS.map((st) => `<button data-st="${st}" class="${st === sel ? 'on' : ''}">${B.cfg.streets[st].name}</button>`).join('')}</div>
      <div class="rows">
        <div class="row"><span class="rl">↑ ${c.fwd}</span><span class="step"><span>נתיבי רכב</span><button data-k="fwd" data-d="-1" ${s.fwd <= 0 ? 'disabled' : ''}>−</button><b>${s.fwd}</b><button data-k="fwd" data-d="1" ${s.fwd >= 2 || !tryIt({ fwd: s.fwd + 1 }) ? 'disabled' : ''}>+</button></span>
          <label class="chk"><input type="checkbox" data-k="busFwd" ${s.busFwd ? 'checked' : ''} ${!s.busFwd && !tryIt({ busFwd: true }) ? 'disabled' : ''}> נת"צ</label></div>
        <div class="row"><span class="rl">↓ ${c.back}</span><span class="step"><span>נתיבי רכב</span><button data-k="back" data-d="-1" ${s.back <= 0 ? 'disabled' : ''}>−</button><b>${s.back}</b><button data-k="back" data-d="1" ${s.back >= 2 || !tryIt({ back: s.back + 1 }) ? 'disabled' : ''}>+</button></span>
          <label class="chk"><input type="checkbox" data-k="busBack" ${s.busBack ? 'checked' : ''} ${!s.busBack && !tryIt({ busBack: true }) ? 'disabled' : ''}> נת"צ</label></div>
        <div class="row"><label class="chk"><input type="checkbox" data-k="bike" ${s.bike ? 'checked' : ''} ${!s.bike && !tryIt({ bike: true }) ? 'disabled' : ''}> שביל אופניים</label>
          <span class="step"><span>חניה</span><button data-k="parking" data-d="-1" ${s.parking <= 0 ? 'disabled' : ''}>−</button><b>${s.parking === 0 ? 'אין' : s.parking === 1 ? 'צד אחד' : 'שני צדדים'}</b><button data-k="parking" data-d="1" ${s.parking >= 2 || !tryIt({ parking: s.parking + 1 }) ? 'disabled' : ''}>+</button></span></div>
      </div>
      ${xsSvg(stripsOfSet(c, s))}
      <p class="muted small">רוחב בין הבניינים ${fmt(c.row, 1)} מ'. מה שנשאר אחרי הנתיבים הולך למדרכה: <b>${fmt(sw, 1)} מ' בכל צד</b>. כפתור אפור = אין מקום (מדרכה מינימלית 1.5 מ').</p>`;
    page.controls.querySelectorAll<HTMLButtonElement>('[data-st]').forEach((b) => (b.onclick = () => { sel = b.dataset.st as StreetId; renderControls(); }));
    page.controls.querySelectorAll<HTMLButtonElement>('button[data-k]').forEach((b) => (b.onclick = () => {
      const k = b.dataset.k as 'fwd' | 'back' | 'parking';
      (s[k] as number) = Math.max(0, Math.min(2, s[k] + +b.dataset.d!));
      changed();
    }));
    page.controls.querySelectorAll<HTMLInputElement>('input[data-k]').forEach((i) => (i.onchange = () => { (s[i.dataset.k as 'bike'] as boolean) = i.checked; changed(); }));
    void stepper;
  }

  function renderBottom() {
    const max = Math.max(...STREETS.map((st) => Math.max(res.streets[st].people, base.streets[st].people)));
    const bar = (st: StreetId) => {
      const r = res.streets[st], b = base.streets[st];
      const parts = [['walk', r.peds, '#3559c7'], ['bus', r.busRiders, '#d93a2b'], ['car', r.cars * B.cfg.assumptions.carOcc, '#2b2f36'], ['bike', r.bikes, '#1f8a4c']] as const;
      return `<div class="brow"><span class="bn">${B.cfg.streets[st].name}</span><span class="bars">${parts.map(([, v, col]) => `<i style="width:${(v / max) * 100}%;background:${col}"></i>`).join('')}<em style="inset-inline-start:${(b.people / max) * 100}%" title="היום"></em></span><b>${fmt(r.people)}</b></div>`;
    };
    page.bottom.innerHTML = `<h2 style="margin-top:0">כמה אנשים עוברים בכל רחוב, בשעה</h2>
      <div class="bl"><span><i style="background:#3559c7"></i>ברגל</span><span><i style="background:#d93a2b"></i>באוטובוס</span><span><i style="background:#2b2f36"></i>ברכב</span><span><i style="background:#1f8a4c"></i>באופניים</span><span><em></em>היום</span></div>
      ${STREETS.map(bar).join('')}
      <p class="muted small">לכל רחוב נספר הקטע העמוס שלו, בשני הכיוונים ובשתי המדרכות. הליכה היא ההנחה לכל רחוב ולא משתנה כאן. מה שמשתנה הוא כמה צפוף למי שהולך.</p>`;
  }

  // ---------- animation ----------
  const polyCache = new Map<string, ReturnType<typeof mkPoly>>();
  const lineOf = (seg: Seg, off: number, back: boolean) => {
    const k = `${seg.id}:${off.toFixed(2)}:${back}`;
    let p = polyCache.get(k);
    if (!p) { const pts = offset(seg.poly.pts, off); p = mkPoly(back ? reverse(pts) : pts); polyCache.set(k, p); }
    return p;
  };
  function buildAgents() {
    const S: Stream[] = [];
    const Cyc = B.cfg.assumptions.cycle;
    for (const a of res.net.arcs) {
      const ss = stripsFor(B, set, a.seg), offs = stripOffsets(ss);
      const ap = res.appr.get(a);
      const red = ap?.signal ? (t: number) => { const tau = t % Cyc; return !(tau >= ap.start! && tau < ap.start! + ap.g); } : undefined;
      const v = res.flow.get(a) ?? 0;
      if (a.lanes > 0) {
        const i = ss.findIndex((s) => s.kind === 'lane' && s.dir === a.dir);
        if (i >= 0) S.push({ poly: lineOf(a.seg, offs[i], a.dir === 'back'), perHour: v, speed: Math.max(3, res.speed.get(a) ?? 8), kind: 'car', red });
      }
    }
    // buses
    for (const line of B.cfg.busLines) {
      const b = res.buses.find((x) => x.name === line.name)!;
      if (!b.ok) continue;
      for (let i = 1; i < line.path.length; i++) {
        const a = res.net.arcs.find((x: Arc) => x.from === line.path[i - 1] && x.to === line.path[i]);
        if (!a) continue;
        const ss = stripsFor(B, set, a.seg), offs = stripOffsets(ss);
        let k = ss.findIndex((s) => s.kind === 'bus' && s.dir === a.dir);
        if (k < 0) k = ss.findIndex((s) => s.kind === 'lane' && s.dir === a.dir);
        if (k < 0) continue;
        const ap = res.appr.get(a);
        const red = ap?.signal ? (t: number) => { const tau = t % Cyc; return !(tau >= ap.start! && tau < ap.start! + ap.g); } : undefined;
        S.push({ poly: lineOf(a.seg, offs[k], a.dir === 'back'), perHour: line.perHour, speed: a.bus ? 6 : Math.max(3, (res.speed.get(a) ?? 6) * 0.85), kind: 'bus', red });
      }
    }
    // bikes and pedestrians on the five streets
    for (const st of STREETS) for (const seg of B.bySt[st]) {
      const ss = stripsFor(B, set, seg), offs = stripOffsets(ss), r = res.streets[st];
      const bi = ss.findIndex((s) => s.kind === 'bike');
      for (const back of [false, true]) {
        if (bi >= 0) S.push({ poly: lineOf(seg, offs[bi] + (back ? 0.6 : -0.6), back), perHour: r.bikes / 2, speed: 5, kind: 'bike' });
        for (const side of [0, ss.length - 1]) S.push({ poly: lineOf(seg, offs[side] + (back ? 0.5 : -0.5), back), perHour: r.peds / 4, speed: 1.3, kind: 'ped' });
      }
    }
    agents.set(S);
  }

  page.legend.innerHTML = `<span><i style="background:#2b2f36;border-radius:2px;width:14px;height:7px"></i>מכונית</span><span><i style="background:#d93a2b;border-radius:2px;width:14px;height:7px"></i>אוטובוס</span><span><i style="background:#1f8a4c"></i>אופניים</span><span><i style="background:#3559c7"></i>הולך רגל</span><span><s style="background:${C.bus}"></s>נת"צ</span><span><s style="background:${C.bike}"></s>שביל אופניים</span><span><s style="background:${C.parking}"></s>חניה</span>`;
  page.method.innerHTML = [
    'הביקוש: כמה מכוניות נכנסות בשעת שיא מכל כניסה לאזור. רובן ממשיכות באותו רחוב, והשאר מתפזרות לפי מרחק.',
    'כל מכונית בוחרת את הדרך המהירה. כשרחוב מתמלא, חלק מהתנועה עובר לדרך אחרת, עד שאף נהג לא יכול לחסוך זמן בהחלפת דרך (שיווי משקל).',
    'ברמזורים: הירוק מתחלק לפי העומס בכל כיוון (שיטת Webster, מחזור של 90 שניות). קיבולת נתיב היא 1,800 מכוניות לשעת ירוק, פחות הפרעות של חניה, אוטובוסים והולכי רגל. ההמתנה מחושבת לפי נוסחת HCM.',
    `כשהנסיעה ברכב מתארכת, חלק מהנהגים מוותרים, עוברים לאמצעי אחר או לשעה אחרת (גמישות ${B.cfg.assumptions.elasticity}). הנוסעים באוטובוס מגיבים לזמן הנסיעה באותה צורה.`,
    `אנשים: ${B.cfg.assumptions.carOcc} נוסעים למכונית ו-${B.cfg.assumptions.busOcc} לאוטובוס. רמת השירות של המדרכה לפי מספר ההולכים לדקה לכל מטר רוחב. כל המספרים הם הנחות לשעת שיא, לא ספירות.`,
  ].map((x) => `<li>${x}</li>`).join('');
  page.extra.innerHTML = `<label class="slider">כמה מכוניות נכנסות לאזור: <b id="cs">100%</b><input type="range" id="carScale" min="0.6" max="1.4" step="0.05" value="1"></label>`;
  const cs = page.extra.querySelector<HTMLInputElement>('#carScale')!;
  cs.oninput = () => { carScale = +cs.value; page.extra.querySelector('#cs')!.textContent = `${Math.round(carScale * 100)}%`; recompute(); };

  apply('today');
  loop(host, (dt) => { agents.step(dt * 2); page.map.drawBase(); agents.draw(page.map); });
}

export function xsSvg(ss: { kind: string; width: number; dir?: string }[]): string {
  const tot = ss.reduce((a, s) => a + s.width, 0), W = 640, k = W / tot;
  let x = 0;
  const NAMES: Record<string, string> = { sidewalk: 'מדרכה', lane: 'רכב', bus: 'נת"צ', bike: 'אופניים', parking: 'חניה', median: 'שדרה' };
  const parts = ss.map((s) => {
    const r = `<g><rect x="${x * k}" y="${s.kind === 'sidewalk' || s.kind === 'median' ? 30 : 38}" width="${Math.max(1, s.width * k - 1)}" height="${s.kind === 'sidewalk' || s.kind === 'median' ? 60 : 52}" fill="${(C as Record<string, string>)[s.kind]}" stroke="#9aa0a8"/>
      <text x="${(x + s.width / 2) * k}" y="22" class="xs-lbl" text-anchor="middle">${s.width * k > 36 ? NAMES[s.kind] : ''}</text>
      <text x="${(x + s.width / 2) * k}" y="108" class="xs-w" text-anchor="middle">${s.width.toFixed(1)}</text>
      ${s.dir ? `<text x="${(x + s.width / 2) * k}" y="72" class="xs-arrow" text-anchor="middle">${s.dir === 'both' ? '⇅' : s.dir === 'fwd' ? '↑' : '↓'}</text>` : ''}</g>`;
    x += s.width;
    return r;
  });
  return `<svg class="xs-svg" viewBox="0 0 ${W} 116" direction="ltr">${parts.join('')}</svg>`;
}
