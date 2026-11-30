import './ui/style.css';
import rawJson from '../blocks/hissin/network.json';
import cfgJson from '../blocks/hissin/simple.json';
import type { RawNetwork } from './engine/types';
import { buildBlock, type SimpleCfg } from './model/block';
import { mountLanes } from './q/lanes';
import { mountParking } from './q/parking';
import { mountPaths } from './q/paths';

const B = buildBlock(rawJson as unknown as RawNetwork, cfgJson as unknown as SimpleCfg);
const Q = (cfgJson as unknown as { questions: Record<string, { title: string; card: string }> }).questions;
const app = document.getElementById('app')!;
const ROUTES: Record<string, (h: HTMLElement, b: typeof B) => void> = { lanes: mountLanes, parking: mountParking, paths: mountPaths };
const ICON: Record<string, string> = {
  lanes: '<svg viewBox="0 0 64 40"><rect x="2" y="4" width="60" height="32" rx="3" fill="#d6d9de"/><rect x="2" y="4" width="20" height="32" fill="#f2c4bd"/><path d="M32 6v28M42 6v28" stroke="#fff" stroke-dasharray="4 4"/><rect x="8" y="10" width="8" height="18" rx="1.5" fill="#d93a2b"/><rect x="26" y="14" width="4" height="8" rx="1" fill="#2b2f36"/><rect x="46" y="20" width="4" height="8" rx="1" fill="#2b2f36"/></svg>',
  parking: '<svg viewBox="0 0 64 40"><rect x="2" y="12" width="60" height="16" fill="#d6d9de"/><g fill="#9aa0a8"><rect x="6" y="5" width="9" height="6"/><rect x="18" y="5" width="9" height="6"/><rect x="42" y="5" width="9" height="6"/><rect x="6" y="29" width="9" height="6"/><rect x="30" y="29" width="9" height="6"/></g><rect x="30" y="5" width="9" height="6" fill="#2e9e5b"/><path d="M14 20h36m-6-5 6 5-6 5" stroke="#1c1f24" stroke-width="2.5" fill="none"/></svg>',
  paths: '<svg viewBox="0 0 64 40"><rect x="2" y="2" width="60" height="36" fill="#e3ded4"/><g fill="#f1ede3"><rect x="6" y="6" width="22" height="12"/><rect x="36" y="6" width="22" height="12"/><rect x="6" y="22" width="22" height="12"/><rect x="36" y="22" width="22" height="12"/></g><path d="M32 2v36M2 20h60" stroke="#e8590c" stroke-width="3" stroke-dasharray="4 3"/></svg>',
};

function route() {
  const id = location.hash.replace('#', '');
  app.dataset.alive = '0';
  const host = document.createElement('div');
  host.className = 'wrap';
  app.replaceChildren(host);
  host.dataset.alive = '1';
  window.scrollTo(0, 0);
  if (ROUTES[id]) { ROUTES[id](host, B); return; }
  host.innerHTML = `
    <h1>${B.cfg.title}</h1>
    <p class="lead">${B.cfg.intro}</p>
    <div class="cards">${Object.entries(Q).map(([k, q]) => `<a class="card" href="#${k}">${ICON[k] ?? ''}<h2>${q.title}</h2><p>${q.card}</p><span class="go">לשאלה ←</span></a>`).join('')}</div>
    <p class="note small">מפה, רחובות, רמזורים, תחנות ושבילי אופניים: שכבות ה-GIS של עיריית תל אביב-יפו. כמויות התנועה הן הנחות לשעת שיא, לא ספירות. בהשראת <a href="https://yonatanback.com/block/">הבלוק של יונתן בק</a>.</p>`;
}
window.addEventListener('hashchange', route);
route();
