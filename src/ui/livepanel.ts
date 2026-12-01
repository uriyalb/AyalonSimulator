// "On the map now": a few live counters from the animation and a sparkline of how they changed over the
// last simulated minutes. Illustration only; the numbers above come from the model.
export interface Series {
  key: string; label: string; color: string; plot?: boolean; fmt?: (v: number) => string; hint?: string;
  /** a rate that needs a couple of simulated minutes before it means anything: show "—" until then */
  warm?: boolean;
  /** the model's value for this series, drawn as a dashed reference line */
  ref?: number;
}

const WIN = 20 * 60; // seconds of history shown
const EVERY = 10;    // sample every 10 simulated seconds
const WARM = 120;    // seconds before warm-up series show a number

export class LivePanel {
  private hist: { t: number; v: Record<string, number> }[] = [];
  private next = 0;
  private t0: number | null = null;
  private lastPaint = 0;
  constructor(private el: HTMLElement, private series: Series[], private title = 'על המפה עכשיו', private note = '') { this.build(); }
  setSeries(series: Series[], note = this.note) { this.series = series; this.note = note; this.reset(); this.build(); }
  reset() { this.hist = []; this.next = 0; this.t0 = null; }
  private build() {
    this.el.className = 'live';
    this.el.innerHTML = `<div class="live-h"><b>${this.title}</b><span class="live-t">הדמיה</span></div>
      <div class="live-c">${this.series.map((s) => `<div class="lc" ${s.hint ? `title="${s.hint}"` : ''}><i style="background:${s.color}"></i><b data-k="${s.key}">—</b><span>${s.label}${s.ref !== undefined ? ` <em class="ref">במודל ${Math.round(s.ref).toLocaleString('he-IL')}</em>` : ''}</span></div>`).join('')}</div>
      <svg class="spark" viewBox="0 0 300 54" preserveAspectRatio="none" aria-hidden="true"><g data-g></g></svg>
      <div class="spark-ax" dir="ltr"><span data-ago></span><span>עכשיו</span></div>
      ${this.note ? `<p class="live-n">${this.note}</p>` : ''}`;
  }
  /** Current values; t = simulated seconds since 08:00. */
  update(t: number, v: Record<string, number>) {
    if (this.t0 === null) this.t0 = t;
    const warm = t - this.t0 >= WARM;
    if (t >= this.next) { this.hist.push({ t, v: { ...v } }); this.next = t + EVERY; while (this.hist.length && this.hist[0].t < t - WIN) this.hist.shift(); }
    const now = performance.now();
    if (now - this.lastPaint < 250) return;
    this.lastPaint = now;
    for (const s of this.series) {
      const b = this.el.querySelector(`[data-k="${s.key}"]`);
      if (!b) continue;
      b.textContent = s.warm && !warm ? '—' : s.fmt ? s.fmt(v[s.key] ?? 0) : Math.round(v[s.key] ?? 0).toLocaleString('he-IL');
      b.toggleAttribute('data-wait', !!s.warm && !warm);
    }
    const ago = this.el.querySelector('[data-ago]');
    if (ago) { const m = this.hist.length > 1 ? Math.round((this.hist[this.hist.length - 1].t - this.hist[0].t) / 60) : 0; ago.textContent = m ? `לפני ${m} דק'` : ''; }
    this.paint(warm);
  }
  private paint(warm: boolean) {
    const g = this.el.querySelector('[data-g]')!;
    const ps = this.series.filter((s) => s.plot);
    // warm-up series are not drawn until they settle (their first minutes are noise)
    const hist = this.hist.filter((h) => warm || !ps.some((s) => s.warm) || h.t - (this.t0 ?? 0) >= WARM);
    if (hist.length < 2 || !ps.length) { g.innerHTML = ''; return; }
    const t0 = hist[0].t, t1 = Math.max(t0 + 60, hist[hist.length - 1].t);
    const max = Math.max(1, ...hist.flatMap((h) => ps.map((s) => h.v[s.key] ?? 0)), ...ps.map((s) => s.ref ?? 0)) * 1.08;
    const X = (t: number) => ((t - t0) / (t1 - t0)) * 300, Y = (v: number) => 50 - (v / max) * 44;
    // thick round-capped lines with a soft fade under each, like the transit-map lines of the design
    g.innerHTML = ps.map((s, i) => {
      const pts = hist.map((h) => `${X(h.t).toFixed(1)},${Y(h.v[s.key] ?? 0).toFixed(1)}`);
      const ref = s.ref !== undefined ? `<line x1="0" x2="300" y1="${Y(s.ref).toFixed(1)}" y2="${Y(s.ref).toFixed(1)}" stroke="${s.color}" stroke-width="1.5" stroke-dasharray="5 4" opacity=".7" vector-effect="non-scaling-stroke"/>` : '';
      return `<defs><linearGradient id="lg${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.color}" stop-opacity=".22"/><stop offset="1" stop-color="${s.color}" stop-opacity="0"/></linearGradient></defs>
        ${ref}<polygon fill="url(#lg${i})" points="${X(hist[0].t).toFixed(1)},54 ${pts.join(' ')} ${X(hist[hist.length - 1].t).toFixed(1)},54"/>
        <polyline fill="none" stroke="${s.color}" stroke-width="3" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round" points="${pts.join(' ')}"/>`;
    }).join('');
  }
}
