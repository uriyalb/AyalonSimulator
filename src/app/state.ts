// A question's state, kept for undo/redo and in the address bar so it can be shared.
import type { Page } from './page';
import { toast } from '../ui/toast';

/** JSON -> UTF-8 -> base64url (and back); null for anything that does not decode. */
export function encodeState(o: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(o));
  let s = ''; for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeState<T>(s: string): T | null {
  try {
    const b = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(b, (c) => c.charCodeAt(0)))) as T;
  } catch { return null; }
}
/** The route part of the address (#nevim-parking) and its shared state (?s=...). */
export function parseHash(h = location.hash): { route: string; s: string | null } {
  const raw = h.replace(/^#/, ''), i = raw.indexOf('?');
  if (i < 0) return { route: raw, s: null };
  return { route: raw.slice(0, i), s: new URLSearchParams(raw.slice(i + 1)).get('s') };
}

/** Undo/redo over JSON snapshots. */
export class History<S> {
  private past: string[] = []; private future: string[] = []; private cur: string;
  constructor(init: S) { this.cur = JSON.stringify(init); }
  /** Record a new state (ignored when it equals the current one). */
  push(s: S): boolean {
    const j = JSON.stringify(s);
    if (j === this.cur) return false;
    this.past.push(this.cur); this.cur = j; this.future = [];
    if (this.past.length > 100) this.past.shift();
    return true;
  }
  undo(): S | null { const p = this.past.pop(); if (p === undefined) return null; this.future.push(this.cur); this.cur = p; return JSON.parse(p); }
  redo(): S | null { const f = this.future.pop(); if (f === undefined) return null; this.past.push(this.cur); this.cur = f; return JSON.parse(f); }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }
}

export interface Stateful<S> { get: () => S; set: (s: S) => void; today: () => void; isToday: () => boolean }

/** Undo, redo, back to today and share, in the control strip; Ctrl/⌘+Z and Shift+Ctrl/⌘+Z; the address
 * bar follows the state. Returns commit(): call it after every finished change. */
export function attachHistory<S>(p: Page, q: Stateful<S>): () => void {
  const H = new History<S>(q.get());
  const bar = document.createElement('div');
  bar.className = 'histbar';
  bar.innerHTML = `<button data-h="undo" title="ביטול (Ctrl+Z)" aria-label="ביטול">↶</button><button data-h="redo" title="חזרה (Ctrl+Shift+Z)" aria-label="חזרה">↷</button><button data-h="today" title="חזרה להיום">היום</button><button data-h="share" title="העתקת קישור למצב הזה">שיתוף</button>`;
  p.tools.parentElement!.querySelector('.mb-play')!.prepend(bar);
  const btn = (k: string) => bar.querySelector<HTMLButtonElement>(`[data-h="${k}"]`)!;
  let urlT = 0;
  const sync = () => {
    btn('undo').disabled = !H.canUndo; btn('redo').disabled = !H.canRedo; btn('today').disabled = q.isToday();
    clearTimeout(urlT);
    urlT = window.setTimeout(() => {
      const { route } = parseHash();
      const url = `${location.pathname}${location.search}#${route}${q.isToday() ? '' : `?s=${encodeState(q.get())}`}`;
      history.replaceState(null, '', url);
    }, 250);
  };
  const undo = () => { const s = H.undo(); if (s) { q.set(s); sync(); } };
  const redo = () => { const s = H.redo(); if (s) { q.set(s); sync(); } };
  btn('undo').onclick = undo; btn('redo').onclick = redo;
  btn('today').onclick = () => { q.today(); if (H.push(q.get())) sync(); };
  btn('share').onclick = async () => {
    sync();
    await new Promise((r) => setTimeout(r, 300));
    try { await navigator.clipboard.writeText(location.href); toast('הקישור הועתק. מי שיפתח אותו יראה בדיוק את המצב הזה.'); }
    catch { toast('אפשר להעתיק את הכתובת משורת הכתובת: היא כוללת את המצב הזה.'); }
  };
  const key = (e: KeyboardEvent) => {
    if (!p.root.isConnected) { window.removeEventListener('keydown', key); return; }
    const t = e.target as HTMLElement;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  };
  window.addEventListener('keydown', key);
  // a shared link: restore its state
  const shared = parseHash().s;
  if (shared) {
    const s = decodeState<S>(shared);
    if (s) { try { q.set(s); H.push(q.get()); } catch { toast('לא הצלחנו לפתוח את המצב מהקישור, אז מוצג המצב של היום.'); q.today(); } }
    else toast('לא הצלחנו לפתוח את המצב מהקישור, אז מוצג המצב של היום.');
  }
  sync();
  return () => { if (H.push(q.get())) sync(); };
}
