import './ui/style.css';
import { applyPaper } from './ui/paper';
import { BLOCKS, getBlock } from './app/blocks';
import { mountLanes } from './q/lanes';
import { mountParking } from './q/parking';
import { mountPaths } from './q/paths';
import type { Block } from './model/block';
import { Stage, type QuestionId } from './ui/stage';
import { icon, type IconName } from './ui/icons';
import { wait, DUR } from './ui/motion';
import { parseHash } from './app/state';

const app = document.getElementById('app')!;
applyPaper();
const QS: Record<string, (h: HTMLElement, b: Block) => void> = { lanes: mountLanes, parking: mountParking, paths: mountPaths };
const Q_ICONS: Record<string, IconName[]> = { lanes: ['car', 'bus', 'bike', 'walk'], parking: ['park', 'car', 'garage'], paths: ['walk', 'bus'] };
const BLOCK_ICONS: Record<string, IconName[]> = { hissin: ['bus', 'bike', 'walk', 'park'], nevim: ['bus', 'bike', 'park', 'garage'], eran: ['rail', 'bus', 'bike', 'walk'] };
const FOOT = `<p class="note">מפות, רחובות, רמזורים, תחנות, שבילי אופניים ועצים: שכבות ה-GIS של עיריית תל אביב-יפו. כמויות התנועה הן הנחות לשעת שיא, לא ספירות. בהשראת <a href="https://yonatanback.com/block/">הבלוק של יונתן בק</a>.</p>`;
const stage = Stage.get();
let screen = '';

/** Measure where the cards sit, so the camera frames the map in the free part of the screen. */
function measure(host: HTMLElement) {
  const hero = host.querySelector<HTMLElement>('.hero'), dock = host.querySelector<HTMLElement>('.blocks-dock .cards');
  const wide = window.innerWidth >= 720;
  const hr = hero?.getBoundingClientRect();
  // wide: the hero sits at the right (RTL start), the cards along the bottom; narrow: hero on top
  stage.inset = {
    top: !wide && hr ? hr.bottom + 8 : 0,
    bottom: dock ? Math.max(0, window.innerHeight - dock.getBoundingClientRect().top + 8) : 0,
    start: wide && hr ? window.innerWidth - hr.left + 8 : 0, end: 0,
  };
}
function pickerHost(cls = ''): HTMLElement {
  const host = document.createElement('div');
  host.className = `picker ${cls}`;
  app.replaceChildren(host);
  window.scrollTo(0, 0);
  return host;
}

/** Screen 1: the city, three blocks on it. */
async function home() {
  const from = screen; screen = 'home';
  const host = pickerHost();
  host.innerHTML = `<div class="wrap"><div class="hero panel"><h1>שלושה בלוקים.<br>שלוש שאלות.<br>רחוב אחד בכל פעם.</h1><p>בכל בלוק יש גינה באמצע ורחובות סביבה. בחרו בלוק על המפה.</p></div></div>
    <div class="blocks-dock"><div class="wrap"><div class="cards">${BLOCKS.map((b) => `<a class="card panel" href="#${b.id}" data-b="${b.id}"><div class="icons">${(BLOCK_ICONS[b.id] ?? []).map((n) => icon(n, 26)).join('')}</div><h2>${b.cfg.name}</h2><p>${b.cfg.card ?? ''}</p><span class="go">לבלוק</span></a>`).join('')}</div>
    <div class="picker-foot panel">${FOOT}</div></div></div>`;
  stage.show();
  await stage.ready();
  measure(host);
  await stage.home(from === 'block');
  const cards = [...host.querySelectorAll<HTMLAnchorElement>('[data-b]')];
  const hot = (id: string | null) => { cards.forEach((c) => { c.classList.toggle('hot', c.dataset.b === id); c.classList.toggle('dim', !!id && c.dataset.b !== id); }); stage.setHover(id); };
  stage.onHover = hot;
  stage.onPick = (id) => go(id);
  cards.forEach((c) => {
    c.onmouseenter = () => hot(c.dataset.b!); c.onmouseleave = () => hot(null);
    c.onfocus = () => hot(c.dataset.b!);
    c.onclick = (e) => { e.preventDefault(); go(c.dataset.b!); };
  });
  async function go(id: string) {
    stage.onHover = null; stage.onPick = null;
    cards.forEach((c) => c.classList.add(c.dataset.b === id ? 'hot' : 'leaving'));
    host.querySelector('.hero')?.classList.add('fade-out');
    await stage.block(id, true);
    flown = id;
    location.hash = id;
  }
}
let flown = '';

/** Screen 2: a block, its three questions over the map. */
async function pickQuestion(id: string) {
  const from = screen; screen = 'block';
  const host = pickerHost();
  const e = BLOCKS.find((b) => b.id === id)!;
  const Q = (e.cfg as unknown as { questions: Record<string, { title: string; card: string }> }).questions;
  host.innerHTML = `<div class="wrap"><div class="hero panel"><a class="back" href="#">→ כל הבלוקים</a><h1 style="margin-top:12px">${e.cfg.name}</h1><p>${e.cfg.intro}</p></div></div>
    <div class="blocks-dock"><div class="wrap"><div class="cards">${Object.entries(Q).map(([k, q]) => `<a class="card panel" href="#${id}-${k}" data-q="${k}"><div class="icons">${(Q_ICONS[k] ?? []).map((n) => icon(n, 26)).join('')}</div><h2>${q.title}</h2><p>${q.card}</p><span class="go">לשאלה</span></a>`).join('')}</div></div></div>`;
  stage.show();
  await stage.ready();
  measure(host);
  // already flown here from the city map: no second move
  if (flown !== id || from !== 'home') await stage.block(id, from === 'home');
  flown = '';
  const cards = [...host.querySelectorAll<HTMLAnchorElement>('[data-q]')];
  cards.forEach((c) => {
    c.onmouseenter = () => { stage.setQuestion(c.dataset.q as QuestionId); cards.forEach((o) => o.classList.toggle('dim', o !== c)); };
    c.onmouseleave = () => { stage.setQuestion(null); cards.forEach((o) => o.classList.remove('dim')); };
    c.onclick = async (ev) => {
      ev.preventDefault();
      const q = c.dataset.q!;
      cards.forEach((o) => o.classList.add(o === c ? 'hot' : 'leaving'));
      host.querySelector('.hero')?.classList.add('fade-out');
      // frame the question's map (the same view the page will open with), then hand over
      const B = await getBlock(id);
      const pts = B.segs.filter((s) => s.street !== 'arm').flatMap((s) => s.poly.pts);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      await Promise.all([stage.frameLocal(id, [Math.min(...xs) - 22, Math.min(...ys) - 22, Math.max(...xs) + 22, Math.max(...ys) + 22], B), wait(DUR.ui)]);
      location.hash = `${id}-${q}`;
    };
  });
  getBlock(id); // start loading the map now
}

async function route() {
  const h = parseHash().route;
  const [bid, qid] = h.split('-');
  if (!bid || !BLOCKS.some((b) => b.id === bid)) return home();
  if (!qid || !QS[qid]) return pickQuestion(bid);
  screen = 'question';
  const host = document.createElement('div');
  host.className = 'wrap';
  app.replaceChildren(host);
  window.scrollTo(0, 0);
  host.innerHTML = '<p class="hint">טוען את המפה…</p>';
  const B = await getBlock(bid);
  if (!host.isConnected) return;
  host.innerHTML = '';
  QS[qid](host, B);
  stage.hide();
  const back = host.querySelector<HTMLAnchorElement>('a.back');
  if (back) { back.href = `#${bid}`; back.textContent = `→ ${B.cfg.name}: כל השאלות`; }
}
window.addEventListener('hashchange', route);
route();
