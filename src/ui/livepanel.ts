// "On the map now": a few live counters from the animation and a sparkline of how they changed over the
// last simulated minutes. Illustration only; the numbers above the map come from the model.
export interface Series { key: string; label: string; color: string; plot?: boolean; fmt?: (v: number) => string; hint?: string }

const WIN = 20 * 60; // seconds of history shown
const EVERY = 10;    // sample every 10 simulated seconds

export class LivePanel {
  private hist: { t: number; v: Record<string, number> }[] = [];
  private cur: Record<string, number> = {};
  private next = 0;
  private lastPaint = 0;
  constructor(private el: HTMLElement, private series: Series[], private title = 'על המפה עכשיו', private note = '') { this.build(); }
  setSeries(series: Series[], note = this.note) { this.series = series; this.note = note; this.hist = []; this.next = 0; this.build(); }
  reset() { this.hist = []; this.next = 0; }
  private build() {
    this.el.className = 'live';
    this.el.innerHTML = `<div class="live-h"><b>${this.title}</b><span class="live-t" data-t></span></div>
      <div class="live-c">${this.series.map((s) => `<div class="lc" ${s.hint ? `title="${s.hint}"` : ''}><i style="background:${s.color}"></i><b data-k="${s.key}">–</b><span>${s.label}</span></div>`).join('')}</div>
      <svg class="spark" viewBox="0 0 300 54" preserveAspectRatio="none"><g data-g></g></svg>
      ${this.note ? `<p class="live-n">${this.note}</p>` : ''}`;
  }
  /** Current values; t = simulated seconds since 08:00. */
  update(t: number, v: Record<string, number>) {
    this.cur = v;
    if (t >= this.next) { this.hist.push({ t, v: { ...v } }); this.next = t + EVERY; while (this.hist.length && this.hist[0].t < t - WIN) this.hist.shift(); }
    const now = performance.now();
    if (now - this.lastPaint < 250) return;
    this.lastPaint = now;
    for (const s of this.series) { const b = this.el.querySelector(`[data-k="${s.key}"]`); if (b) b.textContent = s.fmt ? s.fmt(v[s.key] ?? 0) : Math.round(v[s.key] ?? 0).toLocaleString('he-IL'); }
    const tt = this.el.querySelector('[data-t]');
    if (tt) tt.textContent = this.hist.length > 1 ? `${Math.round((this.hist[this.hist.length - 1].t - this.hist[0].t) / 60)} הדקות האחרונות` : '';
    this.paint();
  }
  private paint() {
    const g = this.el.querySelector('[data-g]')!;
    const ps = this.series.filter((s) => s.plot);
    if (this.hist.length < 2 || !ps.length) { g.innerHTML = ''; return; }
    const t0 = this.hist[0].t, t1 = Math.max(t0 + 60, this.hist[this.hist.length - 1].t);
    const max = Math.max(1, ...this.hist.flatMap((h) => ps.map((s) => h.v[s.key] ?? 0)));
    const X = (t: number) => ((t - t0) / (t1 - t0)) * 300, Y = (v: number) => 50 - (v / max) * 44;
    // thick round-capped lines with a soft fade under each, like the transit-map lines of the design
    g.innerHTML = ps.map((s, i) => {
      const pts = this.hist.map((h) => `${X(h.t).toFixed(1)},${Y(h.v[s.key] ?? 0).toFixed(1)}`);
      return `<defs><linearGradient id="lg${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".22"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient></defs>
        <polygon fill="url(#lg${i})" points="${X(this.hist[0].t).toFixed(1)},54 ${pts.join(' ')} ${X(this.hist[this.hist.length - 1].t).toFixed(1)},54"/>
        <polyline fill="none" stroke="${s.color}" stroke-width="3" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round" points="${pts.join(' ')}"/>`;
    }).join('');
  }
}
