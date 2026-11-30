import './ui/style.css';
import rawJson from '../blocks/hissin/network.json';
import cfgJson from '../blocks/hissin/config.json';
import { buildModel, resolveStrips, linkBearing, armState } from './engine/network';
import type { Model, MNode } from './engine/network';
import { Sim, DT } from './engine/sim';
import { summarize, nodeName, type Summary } from './engine/metrics';
import { DEFAULT_DEMAND, type BlockConfig, type RawNetwork, type ScenarioDef, type DemandParams, type Strip, type SignalPlan } from './engine/types';
import { MapRenderer, type ViewMode, COLORS } from './ui/render';
import { renderXSection, setDirection, TYPE_NAMES } from './ui/xsection';
import { signalHCM, unsignalHCM } from './analytic/hcm';

const raw = rawJson as unknown as RawNetwork;
const cfg = cfgJson as unknown as BlockConfig;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const fmt = (x: number, d = 0) => x.toLocaleString('he-IL', { maximumFractionDigits: d, minimumFractionDigits: d });

// ---------------- state ----------------
const LS = `blocksim:${cfg.id}:scenarios`;
function loadCustom(): ScenarioDef[] { try { return JSON.parse(localStorage.getItem(LS) ?? '[]'); } catch { return []; } }
function saveCustom() { try { localStorage.setItem(LS, JSON.stringify(scenarios.filter((s) => s.id.startsWith('my')))); } catch { /* private mode */ } }
const scenarios: ScenarioDef[] = [...cfg.scenarios.map((s) => structuredClone(s)), ...loadCustom()];
let cur = scenarios[0];
const demand: DemandParams = { ...DEFAULT_DEMAND };
let model: Model, sim: Sim;
let playing = true, speed = 4, mode: ViewMode = 'agents', seed = 1;
let sel: { kind: 'link' | 'node'; id: string } | null = null;
let summary: Summary | null = null;
const WARM = 300; // seconds of simulated warm-up before counting

const renderer = new MapRenderer($<HTMLCanvasElement>('map'), raw);

function rebuild(keepSel = true) {
  model = buildModel(raw, cfg, cur, demand);
  sim = new Sim(model, demand, seed);
  for (let i = 0; i < WARM / DT; i++) sim.step();
  sim.resetStats();
  renderer.setModel(model);
  if (!keepSel || (sel && ((sel.kind === 'link' && !model.linkById.has(sel.id)) || (sel.kind === 'node' && !model.byId.has(sel.id))))) sel = null;
  renderTabs();
  renderPanel();
  summary = null;
}

// ---------------- header / tabs ----------------
$('title').textContent = cfg.title;
$('subtitle').textContent = cfg.subtitle;

function renderTabs() {
  const tabs = $('tabs');
  tabs.innerHTML = '';
  for (const s of scenarios) {
    const b = document.createElement('button');
    b.textContent = s.short || s.name;
    b.className = s === cur ? 'on' : '';
    b.onclick = () => { cur = s; rebuild(); };
    tabs.appendChild(b);
  }
  const add = document.createElement('button');
  add.textContent = '+ תרחיש משלי';
  add.className = 'add';
  add.onclick = () => { cur = forkScenario(cur); rebuild(); };
  tabs.appendChild(add);
  $('what').innerHTML = `${cur.description}${cur.id.startsWith('my') ? ' <button class="link" id="del-sc">מחק תרחיש</button> <button class="link" id="exp-sc">העתק כ-JSON</button>' : ''}${model?.warnings.length ? `<br><span class="warn">${model.warnings.join(' · ')}</span>` : ''}`;
  const del = document.getElementById('del-sc');
  if (del) del.onclick = () => { scenarios.splice(scenarios.indexOf(cur), 1); saveCustom(); cur = scenarios[0]; rebuild(false); };
  const exp = document.getElementById('exp-sc');
  if (exp) exp.onclick = () => {
    const text = JSON.stringify(cur, null, 2);
    const show = () => { const t = document.createElement('textarea'); t.value = text; t.rows = 10; t.style.width = '100%'; $('what').appendChild(t); t.select(); };
    navigator.clipboard?.writeText(text).then(() => { exp.textContent = 'הועתק'; }, show) ?? show();
  };
}

function forkScenario(from: ScenarioDef): ScenarioDef {
  const n = scenarios.filter((s) => s.id.startsWith('my')).length + 1;
  const s: ScenarioDef = { ...structuredClone(from), id: `my${Date.now()}`, name: `התרחיש שלי ${n}`, short: `שלי ${n}`, description: `מבוסס על "${from.name}". שינויים שעושים בעורך נשמרים כאן (בדפדפן הזה).` };
  scenarios.push(s);
  saveCustom();
  return s;
}
function editable(): ScenarioDef {
  if (!cur.id.startsWith('my')) cur = forkScenario(cur);
  return cur;
}

// ---------------- controls ----------------
const pp = $('pp');
pp.onclick = () => { playing = !playing; pp.textContent = playing ? 'עצור' : 'נגן'; };
$('again').onclick = () => { seed++; rebuild(); };
const spd = $('spd');
for (const x of [1, 2, 4, 8, 16, 32]) {
  const b = document.createElement('button');
  b.textContent = `×${x}`; b.className = x === speed ? 'on' : '';
  b.onclick = () => { speed = x; spd.querySelectorAll('button').forEach((y) => (y.className = y === b ? 'on' : '')); };
  spd.appendChild(b);
}
const hourSel = $<HTMLSelectElement>('hour');
for (const [h, name] of [[8, '08:00 בוקר'], [13, '13:00 צהריים'], [18, '18:00 שיא ערב'], [21, '21:00 ערב'], [2, '02:00 לילה']] as [number, string][]) {
  const o = document.createElement('option'); o.value = String(h); o.textContent = name; if (h === demand.hour) o.selected = true; hourSel.appendChild(o);
}
hourSel.onchange = () => { demand.hour = +hourSel.value; rebuild(); };

const VIEWS: [ViewMode, string][] = [['agents', 'אנשים ורכבים'], ['traffic', 'עומס רכב'], ['walk', 'צפיפות על המדרכה'], ['people', 'כמה אנשים עוברים']];
const views = $('views');
for (const [v, name] of VIEWS) {
  const b = document.createElement('button');
  b.textContent = name; b.className = v === mode ? 'on' : '';
  b.onclick = () => { mode = v; views.querySelectorAll('button').forEach((y) => (y.className = y === b ? 'on' : '')); renderLegend(); };
  views.appendChild(b);
}
function renderLegend() {
  const dot = (c: string, t: string, sq = false) => `<span><i style="background:${c};${sq ? 'border-radius:2px;width:14px;height:7px' : ''}"></i>${t}</span>`;
  const sw = (c: string, t: string) => `<span><s style="background:${c}"></s>${t}</span>`;
  let h = dot('#2b2f36', 'מכונית', true) + dot('#d93a2b', 'אוטובוס', true) + dot('#c98a00', 'רכב חלוקה', true) + dot('#1f8a4c', 'אופניים') + dot('#3559c7', 'הולך רגל') + dot('#e8590c', 'מחכה לחצות');
  if (mode === 'agents') h += sw(COLORS.busLane, 'נתיב תח"צ') + sw(COLORS.bikeLane, 'שביל אופניים') + sw(COLORS.parking, 'חניה') + sw(COLORS.loading, 'פריקה וטעינה');
  if (mode === 'traffic') h = sw('rgba(46,158,91,.85)', 'זורם') + sw('rgba(240,180,0,.85)', 'תור בינוני') + sw('rgba(217,58,43,.85)', 'תור לאורך כל הקטע');
  if (mode === 'walk') h = sw('rgba(46,158,91,.85)', 'מרווח (A-B)') + sw('rgba(240,180,0,.85)', 'צפוף (C-D)') + sw('rgba(217,58,43,.85)', 'דחוק מאוד (E-F)');
  if (mode === 'people') h = '<span>עובי הקו לפי מספר האנשים שעוברים בשעה, בכל האמצעים</span>';
  $('legend').innerHTML = h;
}
renderLegend();

// demand sliders
const SL: { k: keyof DemandParams; name: string; min: number; max: number; step: number; fmt: (v: number) => string; rebuild?: boolean }[] = [
  { k: 'carScale', name: 'כמה מכוניות נכנסות', min: 0.2, max: 1.6, step: 0.05, fmt: (v) => `${Math.round(v * 100)}% מההנחה` },
  { k: 'pedScale', name: 'כמה הולכי רגל', min: 0, max: 2, step: 0.05, fmt: (v) => `${Math.round(v * 100)}% מההנחה` },
  { k: 'bikeScale', name: 'כמה רוכבי אופניים', min: 0, max: 3, step: 0.1, fmt: (v) => `${Math.round(v * 100)}% מההנחה` },
  { k: 'sidewalkCycling', name: 'רוכבים על המדרכה כשאין שביל', min: 0, max: 1, step: 0.05, fmt: (v) => `${Math.round(v * 100)}%` },
  { k: 'busOccupancy', name: 'נוסעים באוטובוס', min: 5, max: 90, step: 5, fmt: (v) => `${v}` },
  { k: 'carOccupancy', name: 'נוסעים במכונית', min: 1, max: 2, step: 0.05, fmt: (v) => v.toFixed(2) },
  { k: 'deliveriesPerHour', name: 'עצירות חלוקה לכל 10 עסקים בשעה', min: 0, max: 15, step: 0.5, fmt: (v) => v.toFixed(1) },
  { k: 'cafe', name: 'שולחנות בתי קפה על המדרכה', min: 0, max: 2, step: 0.25, fmt: (v) => `${Math.round(v * 100)}%`, rebuild: true },
];
const sliders = $('sliders');
for (const s of SL) {
  const w = document.createElement('label');
  w.innerHTML = `<span>${s.name}: <b>${s.fmt(demand[s.k] as number)}</b></span><input type="range" min="${s.min}" max="${s.max}" step="${s.step}" value="${demand[s.k]}">`;
  const inp = w.querySelector('input')!, b = w.querySelector('b')!;
  inp.oninput = () => { (demand[s.k] as number) = +inp.value; b.textContent = s.fmt(+inp.value); if (!s.rebuild) sim.d = demand; };
  inp.onchange = () => { if (s.rebuild) rebuild(); };
  sliders.appendChild(w);
}

// ---------------- map interaction ----------------
const cv = $<HTMLCanvasElement>('map');
cv.addEventListener('click', (e) => {
  const r = cv.getBoundingClientRect();
  sel = renderer.hit(e.clientX - r.left, e.clientY - r.top);
  renderPanel();
  if (sel) $('panel').scrollIntoView({ behavior: 'auto', block: 'nearest' });
});
function resize() { const w = cv.parentElement!.clientWidth; cv.style.height = `${Math.round(Math.min(w * 0.82, 720))}px`; renderer.resize(); }
window.addEventListener('resize', resize);

// ---------------- selection panel ----------------
function renderPanel() {
  const host = $('panel');
  if (!sel) { host.innerHTML = '<p class="hint">לחצו על רחוב במפה כדי לראות ולשנות את החתך שלו, או על צומת כדי לראות עומס ולשנות רמזור.</p>'; return; }
  if (sel.kind === 'link') return linkPanel(host, sel.id);
  return nodePanel(host, model.byId.get(sel.id)!);
}

function linkPanel(host: HTMLElement, id: string) {
  const l = model.linkById.get(id)!;
  const strips = l.strips;
  const lanes = (d: 'ab' | 'ba') => strips.filter((s) => (s.type === 'lane' || s.type === 'busLane') && (s.dir === d || s.dir === 'both')).length;
  const mode = lanes('ab') && lanes('ba') ? 'two' : lanes('ab') ? 'ab' : lanes('ba') ? 'ba' : 'none';
  const b = linkBearing(l.raw);
  const st = summary?.streets.find((x) => x.name === l.name);
  host.innerHTML = `<h3>${l.name} <span class="muted">· קטע <bdi>${l.id}</bdi> · ${fmt(l.poly.len)} מ'</span></h3>
    ${cfg.streets[l.name]?.verify ? `<p class="verify">לבדיקה: ${cfg.streets[l.name].verify}</p>` : ''}
    <div class="dirbtns">כיוון נסיעה:
      <button data-m="two" class="${mode === 'two' ? 'on' : ''}">דו-סטרי</button>
      <button data-m="ab" class="${mode === 'ab' ? 'on' : ''}">רק לכיוון ${compassName(b)}</button>
      <button data-m="ba" class="${mode === 'ba' ? 'on' : ''}">רק לכיוון ${compassName(b + 180)}</button>
      <button data-m="none" class="${mode === 'none' ? 'on' : ''}">סגור לרכב</button></div>
    <div id="xs"></div>
    <label class="chk"><input type="checkbox" id="allstreet" checked> להחיל את השינוי על כל הקטעים של ${l.name}</label>
    <p class="muted small">${l.side.left ? `מדרכה שמאלית: רוחב הליכה אפקטיבי ${l.side.left.eff.toFixed(1)} מ'${l.side.left.trees ? ` (${l.side.left.trees} עצים)` : ''}${l.side.left.cafe ? `, בתי קפה ${l.side.left.cafe.toFixed(1)} מ'` : ''}. ` : ''}${l.side.right ? `מדרכה ימנית: ${l.side.right.eff.toFixed(1)} מ'${l.side.right.trees ? ` (${l.side.right.trees} עצים)` : ''}${l.side.right.cafe ? `, בתי קפה ${l.side.right.cafe.toFixed(1)} מ'` : ''}.` : ''}
    ${st ? `<br>עד עכשיו, בקטע העמוס ביותר של הרחוב לכל אמצעי: ${fmt(st.cars)} מכוניות, ${fmt(st.buses)} אוטובוסים, ${fmt(st.bikes)} אופניים ו-${fmt(st.peds)} הולכי רגל בשעה.` : ''}</p>`;
  const apply = (next: Strip[]) => {
    const sc = editable();
    sc.links = sc.links ?? {};
    sc.links[l.id] = { strips: next };
    if ((document.getElementById('allstreet') as HTMLInputElement)?.checked) {
      for (const o of model.links) {
        if (o === l || o.name !== l.name) continue;
        const same = Math.abs(((linkBearing(o.raw) - b + 540) % 360) - 180) <= 90;
        const copy = next.map((s) => ({ ...s }));
        const oriented = same ? copy : copy.reverse().map((s) => ({ ...s, dir: s.dir === 'ab' ? 'ba' as const : s.dir === 'ba' ? 'ab' as const : s.dir }));
        sc.links[o.id] = { strips: oriented };
      }
    }
    saveCustom();
    rebuild();
  };
  host.querySelectorAll<HTMLButtonElement>('.dirbtns button').forEach((x) => (x.onclick = () => apply(setDirection(strips, x.dataset.m as 'two'))));
  renderXSection(host.querySelector('#xs')!, { strips, bearing: b, rowWidth: l.raw.rowWidth, onChange: apply });
}

function compassName(b: number) {
  const names = ['צפון', 'צפון-מזרח', 'מזרח', 'דרום-מזרח', 'דרום', 'דרום-מערב', 'מערב', 'צפון-מערב'];
  return names[Math.round(((b % 360) + 360) % 360 / 45) % 8];
}

function nodePanel(host: HTMLElement, n: MNode) {
  const row = summary?.nodes.find((x) => x.node === n);
  let h = `<h3>${nodeName(n)} <span class="muted">· צומת <bdi>${n.id}</bdi>${n.signal ? ' · מרומזר' : ' · לא מרומזר'}</span></h3>`;
  if (row) h += `<p>עיכוב ממוצע לרכב בגישה לצומת: <b>${fmt(row.delay)} שניות</b> (רמת שירות ${row.los}), ${fmt(row.n)} רכבים בשעה.${row.hcmDelay !== undefined ? ` לפי נוסחאות HCM, מאותן ספירות: ${fmt(row.hcmDelay)} שניות (${row.hcmLos}), רוויה מקסימלית ${fmt(row.hcmX ?? 0, 2)}.` : ''}</p>`;
  if (n.signal) {
    const sig = n.signal;
    const hcm = signalHCM(sim, n);
    h += `<div class="sig"><label class="chk"><input type="checkbox" id="adapt" ${sig.adaptive ? 'checked' : ''}> רמזור אדפטיבי (מחלק את הירוק לפי התורים בכל מחזור)</label>
      <div class="row">אורך מחזור <input type="number" id="cyc" min="40" max="180" step="5" value="${Math.round(sig.cycle)}"> שניות</div>
      <table class="tbl"><tr><th>פאזה</th><th>גישות</th><th>ירוק (ש')</th></tr>
      ${sig.phases.map((p, i) => `<tr><td>${i + 1}</td><td>${p.arms.map((a) => a.link.name).join(' + ') || 'הולכי רגל'}</td><td><input type="number" class="g" data-i="${i}" min="5" max="120" value="${Math.round(p.green)}" ${sig.adaptive ? 'disabled' : ''}></td></tr>`).join('')}</table>
      <p class="muted small">בין פאזות: 3 שניות צהוב ו-2 אדום לכולם. הולכי רגל חוצים כשהתנועה הישרה שחוצה את המעבר שלהם עומדת.</p></div>`;
    if (hcm.length) h += `<table class="tbl"><tr><th>גישה</th><th>נתיבים</th><th>רכבים/שעה</th><th>קיבולת</th><th>רוויה</th><th>עיכוב HCM</th></tr>${hcm.map((a) => `<tr><td>${a.name}</td><td>${a.lanes}</td><td>${fmt(a.v)}</td><td>${fmt(a.c)}</td><td class="${a.X > 1 ? 'bad' : a.X > 0.85 ? 'mid' : ''}">${fmt(a.X, 2)}</td><td>${fmt(a.d)} (${a.los})</td></tr>`).join('')}</table>`;
  } else {
    const u = unsignalHCM(sim, n);
    if (u.length) h += `<table class="tbl"><tr><th>גישה משנית</th><th>רכבים/שעה</th><th>זרם עדיף</th><th>קיבולת</th><th>עיכוב HCM</th></tr>${u.map((a) => `<tr><td>${a.name}</td><td>${fmt(a.v)}</td><td>${fmt(a.vc)}</td><td>${fmt(a.c)}</td><td>${fmt(a.d)} (${a.los})</td></tr>`).join('')}</table>`;
    h += `<button id="mksig">הוסף רמזור בצומת הזה</button>`;
  }
  // turn bans
  const pairs = new Map<string, { from: string; to: string; key: string }>();
  for (const ia of n.arms) for (const oa of n.arms) {
    if (ia === oa || !ia.inLanes.some((l) => l.kind !== 'bike') || !oa.outLanes.some((l) => l.kind !== 'bike')) continue;
    const key = `${ia.link.id}>${n.id}>${oa.link.id}`;
    pairs.set(key, { from: ia.link.name, to: oa.link.name, key });
  }
  const bans = new Set([...(cfg.bans ?? []), ...(cur.bans ?? [])]);
  if (pairs.size) h += `<details><summary>איסורי פנייה</summary><div class="bans">${[...pairs.values()].map((p) => `<label class="chk"><input type="checkbox" data-k="${p.key}" ${bans.has(p.key) ? 'checked' : ''}> אסור מ${p.from} ל${p.to}</label>`).join('')}</div></details>`;
  host.innerHTML = h;
  const planOf = (): SignalPlan => ({ cycle: Math.round(n.signal!.cycle), phases: n.signal!.phases.map((p) => ({ arms: p.arms.map((a) => a.link.id), green: Math.round(p.green) })) });
  const setPlan = (p: SignalPlan | 'auto' | 'none') => { const sc = editable(); sc.signals = { ...(sc.signals ?? {}), [n.id]: p }; saveCustom(); rebuild(); };
  const ad = document.getElementById('adapt') as HTMLInputElement | null;
  if (ad) ad.onchange = () => setPlan(ad.checked ? 'auto' : planOf());
  const cyc = document.getElementById('cyc') as HTMLInputElement | null;
  if (cyc) cyc.onchange = () => { const p = planOf(); const k = (+cyc.value - p.phases.length * 5) / p.phases.reduce((s, x) => s + x.green, 0); p.phases.forEach((x) => (x.green = Math.max(5, Math.round(x.green * k)))); p.cycle = +cyc.value; setPlan(p); };
  host.querySelectorAll<HTMLInputElement>('input.g').forEach((g) => (g.onchange = () => { const p = planOf(); p.phases[+g.dataset.i!].green = +g.value; p.cycle = p.phases.reduce((s, x) => s + x.green + 5, 0); setPlan(p); }));
  const mk = document.getElementById('mksig');
  if (mk) mk.onclick = () => setPlan('auto');
  host.querySelectorAll<HTMLInputElement>('.bans input').forEach((c) => (c.onchange = () => {
    const sc = editable();
    const set = new Set(sc.bans ?? []);
    if (c.checked) set.add(c.dataset.k!); else set.delete(c.dataset.k!);
    sc.bans = [...set]; saveCustom(); rebuild();
  }));
}

// ---------------- KPIs and tables ----------------
function los(l: string) { return `<span class="los los-${l}">${l}</span>`; }
function renderKpis() {
  summary = summarize(sim);
  const s = summary;
  const mins = Math.round(s.minutes);
  $('clock').textContent = `${String(demand.hour).padStart(2, '0')}:${String(Math.floor(mins % 60)).padStart(2, '0')} · ${mins} דקות נמדדו`;
  const wn = s.worstNode, ww = s.worstWalk;
  const early = s.minutes < 3; // per-hour rates from the first minutes are mostly noise
  $('kpi').innerHTML = `
    <div class="good"><b>${early ? '…' : fmt(s.personsPerHour)}</b>אנשים בשעה עוברים באזור<small>${early ? 'מודד, המספר יופיע אחרי 3 דקות סימולציה' : `הליכה ${fmt(s.byMode.walk)} · אוטובוס ${fmt(s.byMode.bus)} · רכב ${fmt(s.byMode.car)} · אופניים ${fmt(s.byMode.bike)}`}</small></div>
    <div class="${s.vehDelay > 120 ? 'bad' : ''}"><b>${fmt(s.vehDelay / 60, 1)}</b>דקות עיכוב לנסיעה ברכב<small>לעומת נסיעה בכביש פנוי, כולל המתנה לפני הכניסה</small></div>
    <div class="${s.outside > 20 ? 'bad' : ''}"><b>${fmt(s.outside)}</b>מכוניות תקועות לפני הכניסה למפה<small>כשהן רבות, הביקוש גדול מהקיבולת</small></div>
    <div class="${wn && wn.los >= 'E' ? 'bad' : ''}"><b>${wn ? los(wn.los) : '–'}</b>הצומת העמוס ביותר<small>${wn ? `${wn.name}: ${fmt(wn.delay)} ש' לרכב` : ''}</small></div>
    <div class="${ww && ww.losFlow >= 'D' ? 'bad' : ''}"><b>${ww ? los(ww.losFlow) : '–'}</b>המדרכה העמוסה ביותר<small>${ww ? `${ww.name}: ${fmt(ww.perHour)} הולכים בשעה על ${ww.eff.toFixed(1)} מ'` : ''}</small></div>
    <div><b>${fmt(s.crossWait)}</b>שניות המתנה במעבר חצייה<small>ממוצע לכל הולך רגל שחיכה</small></div>`;
  const max = Math.max(1, ...s.streets.map((r) => r.persons));
  $('streets').innerHTML = `<div class="tblwrap"><table class="tbl streets"><tr><th>רחוב</th><th>מכוניות</th><th>אוטובוסים</th><th>אופניים</th><th>הולכי רגל</th><th>אנשים בשעה</th></tr>${s.streets.map((r) => `<tr><td>${r.name}</td><td>${fmt(r.cars)}</td><td>${fmt(r.buses)}</td><td>${fmt(r.bikes)}</td><td>${fmt(r.peds)}</td><td class="barcell"><span class="bar" style="width:${(r.persons / max) * 100}%"></span><b>${fmt(r.persons)}</b></td></tr>`).join('')}</table></div>`;
}

// ---------------- comparison ----------------
$('compare').onclick = async () => {
  const btn = $<HTMLButtonElement>('compare');
  btn.disabled = true;
  const rows: { sc: ScenarioDef; s: Summary }[] = [];
  const SEEDS = [1, 2];
  for (const sc of scenarios) {
    const runs: Summary[] = [];
    for (const sd of SEEDS) {
      btn.textContent = `מריץ: ${sc.name} (${runs.length + 1}/${SEEDS.length})…`;
      const m = buildModel(raw, cfg, sc, demand);
      const x = new Sim(m, { ...demand }, sd);
      const total = (600 + 1800) / DT;
      for (let i = 0; i < total; i++) {
        x.step();
        if (i === 600 / DT) x.resetStats();
        if (i % 2000 === 0) await new Promise((r) => setTimeout(r, 0));
      }
      runs.push(summarize(x));
    }
    // average the headline numbers over the seeds (single runs are noisy)
    const s = runs[0];
    const avg = (f: (x: Summary) => number) => runs.reduce((a, x) => a + f(x), 0) / runs.length;
    rows.push({ sc, s: { ...s, personsPerHour: avg((x) => x.personsPerHour), byMode: { ...s.byMode, walk: avg((x) => x.byMode.walk) }, vehDelay: avg((x) => x.vehDelay), outside: avg((x) => x.outside), crossWait: avg((x) => x.crossWait) } });
  }
  btn.disabled = false; btn.textContent = 'השוו שוב';
  const base = rows[0].s;
  const delta = (v: number, b: number, goodUp: boolean) => { const d = b ? ((v - b) / b) * 100 : 0; if (Math.abs(d) < 2) return ''; const good = goodUp ? d > 0 : d < 0; return ` <span class="${good ? 'g' : 'r'}">${d > 0 ? '+' : ''}${fmt(d)}%</span>`; };
  $('cmp').innerHTML = `<table class="tbl"><tr><th>תרחיש</th><th>אנשים בשעה</th><th>מהם הולכים</th><th>עיכוב לרכב (דק')</th><th>תקועים בכניסה</th><th>צומת עמוס</th><th>מדרכה עמוסה</th><th>המתנה במעבר (ש')</th></tr>
    ${rows.map(({ sc, s }) => `<tr><td>${sc.name}</td><td>${fmt(s.personsPerHour)}${delta(s.personsPerHour, base.personsPerHour, true)}</td><td>${fmt(s.byMode.walk)}</td><td>${fmt(s.vehDelay / 60, 1)}${delta(s.vehDelay, base.vehDelay, false)}</td><td>${fmt(s.outside)}</td><td>${s.worstNode ? `${los(s.worstNode.los)} ${s.worstNode.name}` : ''}</td><td>${s.worstWalk ? `${los(s.worstWalk.losFlow)} ${s.worstWalk.name}` : ''}</td><td>${fmt(s.crossWait)}${delta(s.crossWait, base.crossWait, false)}</td></tr>`).join('')}</table>`;
};

// ---------------- method / field check ----------------
$('method').innerHTML = [
  'הרחובות, הצמתים, כיווני הנסיעה, הרמזורים, תחנות האוטובוס, שבילי האופניים, נתיבי התח"צ, העצים והעסקים נלקחו מה-GIS של עיריית תל אביב. רוחבי הנתיבים והמדרכות הם הערכה, וכל אחד מהם ניתן לשינוי.',
  'מכוניות: כל מכונית שומרת מרחק מזו שלפניה (מודל IDM), עוצרת ברמזור, מחכה לפער של 4-5 שניות כשהיא צריכה לתת זכות קדימה, ולא נכנסת לצומת אם אין לה מקום לצאת ממנו. בתנאים האלה נתיב מוציא כ-1,900 מכוניות לשעת ירוק, כמו במדריך הקיבולת האמריקאי (HCM).',
  'הנתיב שכל מכונית בוחרת תלוי בזמני הנסיעה העדכניים, ולכן פקק ברחוב ראשי שולח חלק מהתנועה לרחובות הפנימיים.',
  'אוטובוסים עוצרים בתחנות לפי מספר הממתינים. בשעות הפעילות רק הם נוסעים בנתיב התח"צ. רכבי חלוקה עוצרים מול עסקים: נכנסים למפרץ חניה אם יש כזה, ואם אין, חוסמים נתיב.',
  'הולכי רגל: הולכים מכתובות, מעסקים, מתחנות וממוקדים (דיזנגוף סנטר, הבימה) ליעד אקראי קרוב. המהירות שלהם יורדת כשהמדרכה צפופה (נוסחת ויידמן). עצים, ריהוט ושולחנות בתי קפה מצרים את רוחב ההליכה. במעבר מרומזר הם חוצים רק כשיש להם מספיק ירוק, ובמעבר לא מרומזר מכוניות עוצרות להם.',
  'אופניים: נוסעים בשביל אם יש, ואם אין, נוסעים בכביש ומאטים את המכוניות שמאחור. חלק מהרוכבים עולים על המדרכה (לפי ההנחה), תופסים שם מקום של שני הולכי רגל, ונספרים כמפגש עם הולכי רגל.',
  'רמזורים: כרגע אין לנו את תוכניות הרמזורים של העירייה, ולכן הם אדפטיביים: בכל מחזור של 90 שניות הירוק מתחלק לפי התורים. אפשר לקבוע תוכנית קבועה בלחיצה על הצומת.',
  'רמות שירות A עד F: לצמתים לפי העיכוב הממוצע, ולמדרכות לפי מספר ההולכים לדקה למטר רוחב (HCM). ליד הסימולציה מחושבת גם קיבולת לפי נוסחאות HCM מאותן ספירות, כדי שאפשר יהיה להשוות.',
  'כמויות הרכב, ההולכים והאופניים הן הנחות לשעת השיא, ולא ספירות. ברגע שיהיו ספירות אמיתיות, מכיילים אותן בקובץ התצורה.',
].map((x) => `<li>${x}</li>`).join('');
$('field').innerHTML = cfg.fieldCheck.map((x) => `<li>${x}</li>`).join('');

// ---------------- loop ----------------
resize();
rebuild();
let lastKpi = 0, last: number | null = null;
function frame(t: number) {
  if (last !== null && playing) {
    const wall = Math.min(0.1, (t - last) / 1000);
    const simSec = wall * speed;
    const n = Math.max(1, Math.round(simSec / DT));
    for (let i = 0; i < n; i++) sim.step();
  }
  last = t;
  renderer.draw(sim, mode, sel);
  if (t - lastKpi > 700) { lastKpi = t; renderKpis(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
// headless hook for tests
(window as unknown as { __sim: () => Sim; __r: MapRenderer }).__sim = () => sim;
(window as unknown as { __r: MapRenderer }).__r = renderer;
void armState; void resolveStrips; void TYPE_NAMES;
