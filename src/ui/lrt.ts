// The light rail's track as one continuous line per direction: along the street's axis, at the track's
// lateral position in each segment, blending smoothly where that position changes (around the island
// platform), so trams and the drawn rails never jog at a junction.
import { mkPoly, at, roundCorners, type Poly, type Pt } from '../engine/geom';
import type { Block, Seg, Strip, LrtCfg } from '../model/block';
import { stripOffsets } from '../model/block';

const BLEND = 15; // metres either side of a change in track position

export function lrtAlignment(B: Block, stripsOf: (s: Seg) => Strip[], L: LrtCfg, dir: 'fwd' | 'back'): Poly | null {
  const path = dir === 'fwd' ? L.path : [...L.path].reverse();
  const pieces: { seg: Seg; trav: 'fwd' | 'back'; o: number }[] = [];
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const seg = B.segs.find((s) => (s.a === a && s.b === b) || (s.a === b && s.b === a));
    if (!seg) continue;
    const trav = seg.a === a ? 'fwd' : 'back';
    const ss = stripsOf(seg), offs = stripOffsets(ss);
    const k = ss.findIndex((x) => x.kind === 'lrt' && x.dir === trav);
    if (k < 0) return null;
    // offsets are to the left of a->b; in the travel frame they flip on a backward segment
    pieces.push({ seg, trav, o: trav === 'fwd' ? offs[k] : -offs[k] });
  }
  if (!pieces.length) return null;
  // the axis in travel order, with the arc length where each piece starts
  const axis: Pt[] = [], starts: number[] = [];
  let acc = 0;
  for (const p of pieces) {
    const pts = p.trav === 'fwd' ? p.seg.poly.pts : [...p.seg.poly.pts].reverse();
    starts.push(acc);
    axis.push(...(axis.length ? pts.slice(1) : pts));
    acc += p.seg.len;
  }
  const A = mkPoly(axis);
  const offAt = (s: number) => {
    let k = 0;
    while (k < pieces.length - 1 && s >= starts[k + 1]) k++;
    let o = pieces[k].o;
    // blend toward the neighbour across the nearest boundary
    if (k + 1 < pieces.length && starts[k + 1] - s < BLEND) o = mix(pieces[k].o, pieces[k + 1].o, (s - (starts[k + 1] - BLEND)) / (2 * BLEND));
    else if (k > 0 && s - starts[k] < BLEND) o = mix(pieces[k - 1].o, pieces[k].o, (s - (starts[k] - BLEND)) / (2 * BLEND));
    return o;
  };
  const out: Pt[] = [];
  for (let s = 0; s <= A.len; s += 1.5) { const q = at(A, s), o = offAt(s); out.push([q.x - q.dy * o, q.y + q.dx * o]); }
  const q = at(A, A.len), o = offAt(A.len);
  out.push([q.x - q.dy * o, q.y + q.dx * o]);
  return mkPoly(roundCorners(out, 12, 0.02));
}
function mix(a: number, b: number, t: number) { const u = Math.max(0, Math.min(1, t)), e = u * u * (3 - 2 * u); return a + (b - a) * e; }
