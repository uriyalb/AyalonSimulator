import './ui/style.css';
import { BLOCKS, getBlock } from './app/blocks';
import { stripsFor, segName } from './model/block';
import { gardenPolys } from './model/walk';
import { BaseMap } from './ui/basemap';
import { mountLanes } from './q/lanes';
import { mountParking } from './q/parking';
import { mountPaths } from './q/paths';
import type { Block } from './model/block';

const app = document.getElementById('app')!;
const QS: Record<string, (h: HTMLElement, b: Block) => void> = { lanes: mountLanes, parking: mountParking, paths: mountPaths };
const ICON: Record<string, string> = {
  lanes: '<svg viewBox="0 0 64 40"><rect x="2" y="4" width="60" height="32" rx="3" fill="#d6d9de"/><rect x="2" y="4" width="20" height="32" fill="#f2c4bd"/><path d="M32 6v28M42 6v28" stroke="#fff" stroke-dasharray="4 4"/><rect x="8" y="10" width="8" height="18" rx="1.5" fill="#d93a2b"/><rect x="26" y="14" width="4" height="8" rx="1" fill="#2b2f36"/><rect x="46" y="20" width="4" height="8" rx="1" fill="#2b2f36"/></svg>',
  parking: '<svg viewBox="0 0 64 40"><rect x="2" y="12" width="60" height="16" fill="#d6d9de"/><g fill="#9aa0a8"><rect x="6" y="5" width="9" height="6"/><rect x="18" y="5" width="9" height="6"/><rect x="42" y="5" width="9" height="6"/><rect x="6" y="29" width="9" height="6"/><rect x="30" y="29" width="9" height="6"/></g><rect x="30" y="5" width="9" height="6" fill="#2e9e5b"/><path d="M14 20h36m-6-5 6 5-6 5" stroke="#1c1f24" stroke-width="2.5" fill="none"/></svg>',
  paths: '<svg viewBox="0 0 64 40"><rect x="2" y="2" width="60" height="36" fill="#e3ded4"/><g fill="#f1ede3"><rect x="6" y="6" width="22" height="12"/><rect x="36" y="6" width="22" height="12"/><rect x="6" y="22" width="22" height="12"/><rect x="36" y="22" width="22" height="12"/></g><path d="M32 2v36M2 20h60" stroke="#e8590c" stroke-width="3" stroke-dasharray="4 3"/></svg>',
};
const FOOT = `<p class="note small">מפות, רחובות, רמזורים, תחנות, שבילי אופניים ועצים: שכבות ה-GIS של עיריית תל אביב-יפו. כמויות התנועה הן הנחות לשעת שיא, לא ספירות. בהשראת <a href="https://yonatanback.com/block/">הבלוק של יונתן בק</a>.</p>`;

function fresh(): HTMLElement {
  const host = document.createElement('div');
  host.className = 'wrap';
  app.replaceChildren(host);
  window.scrollTo(0, 0);
  return host;
}

/** Screen 1: pick a block. */
function pickBlock() {
  const host = fresh();
  host.innerHTML = `<h1>שלושה בלוקים בתל אביב</h1>
    <p class="lead">בכל בלוק יש גינה באמצע ורחובות סביבה. בחרו בלוק, ואז שאלה: כמה אנשים עוברים בנתיב, לאן לכוון את הרחובות הפנימיים, ומה היה קורה עם משעול בין הבתים.</p>
    <div class="cards">${BLOCKS.map((b) => `<a class="card block" href="#${b.id}"><canvas class="thumb" data-b="${b.id}"></canvas><h2>${b.cfg.name}</h2><p>${b.cfg.card ?? ''}</p><span class="go">לבלוק ←</span></a>`).join('')}</div>${FOOT}`;
  host.querySelectorAll<HTMLCanvasElement>('canvas.thumb').forEach((cv) => {
    getBlock(cv.dataset.b!).then((B) => { if (cv.isConnected) drawThumb(cv, B); });
  });
}

function drawThumb(cv: HTMLCanvasElement, B: Block) {
  const m = new BaseMap(cv, B, (seg) => stripsFor(B, B.today, seg));
  m.resize();
  m.drawBase();
  const ctx = m.ctx;
  ctx.fillStyle = 'rgba(46,158,91,.55)';
  for (const g of gardenPolys(B)) { m.path(g, true); ctx.fill(); }
  ctx.strokeStyle = 'rgba(31,95,191,.85)'; ctx.lineWidth = 2 * m.dpr; m.path(B.boundary, true); ctx.stroke();
  void segName;
}

/** Screen 2: pick a question for a block. */
async function pickQuestion(id: string) {
  const host = fresh();
  const e = BLOCKS.find((b) => b.id === id)!;
  const Q = (e.cfg as unknown as { questions: Record<string, { title: string; card: string }> }).questions;
  host.innerHTML = `<a class="back" href="#">→ כל הבלוקים</a>
    <h1>${e.cfg.title}</h1><p class="lead">${e.cfg.intro}</p>
    <div class="cards">${Object.entries(Q).map(([k, q]) => `<a class="card" href="#${id}-${k}">${ICON[k] ?? ''}<h2>${q.title}</h2><p>${q.card}</p><span class="go">לשאלה ←</span></a>`).join('')}</div>${FOOT}`;
  getBlock(id); // start loading the map now
}

async function route() {
  const h = location.hash.replace('#', '');
  const [bid, qid] = h.split('-');
  if (!bid || !BLOCKS.some((b) => b.id === bid)) return pickBlock();
  if (!qid || !QS[qid]) return pickQuestion(bid);
  const host = fresh();
  host.innerHTML = '<p class="hint">טוען את המפה…</p>';
  const B = await getBlock(bid);
  if (!host.isConnected) return;
  host.innerHTML = '';
  QS[qid](host, B);
  const back = host.querySelector<HTMLAnchorElement>('a.back');
  if (back) { back.href = `#${bid}`; back.textContent = `→ ${B.cfg.name}: כל השאלות`; }
}
window.addEventListener('hashchange', route);
route();
