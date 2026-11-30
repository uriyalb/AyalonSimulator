import raw from '../blocks/hissin/network.json';
import cfg from '../blocks/hissin/simple.json';
import { buildBlock, type SimpleCfg } from '../src/model/block';
import { baseGraph, evaluate, countBuildings, inside } from '../src/model/walk';
import { at } from '../src/engine/geom';
const B = buildBlock(raw as any, cfg as unknown as SimpleCfg);
const G = baseGraph(B);
console.log('nodes', G.nodes.length, 'edges', G.edges.length);
let t = performance.now();
const base = evaluate(B, G, []);
console.log('ms', (performance.now() - t).toFixed(0), 'cross', base.crossBlock.toFixed(2), 'bus', base.toBus.toFixed(2), 'poi', base.toPoi.toFixed(2), 'doors', base.doorAnchors.length);
// candidate passages: from Hissin sidewalk points to Dizengoff (north) / Ben Zion (south) sidewalks, straight, few buildings
const blds = B.raw.background.buildings.map(f => { const o: [number, number][] = []; for (let i = 0; i < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; });
const sw = (name: string) => G.edges.filter(e => e.kind === 'sidewalk' && e.street === name);
const his = sw('חיסין'), diz = sw('דיזנגוף'), bz = sw('בן ציון'), kg = sw("קינג ג'ורג'"), tar = sw('תרס"ט');
const cands: { a: [number, number]; b: [number, number]; n: number; len: number; to: string }[] = [];
for (const [targets, name] of [[diz, 'diz'], [bz, 'bz'], [kg, 'kg'], [tar, 'tar']] as const) {
  for (const e of his) for (let s = 5; s < e.poly.len - 5; s += 6) {
    const q = at(e.poly, s); const a: [number, number] = [q.x, q.y];
    for (const f of targets) for (let u = 5; u < f.poly.len - 5; u += 6) {
      const r = at(f.poly, u); const b: [number, number] = [r.x, r.y];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len > 90 || len < 15) continue;
      const mid: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (!inside(B.boundary, mid[0], mid[1])) continue;
      const n = countBuildings(blds, [a, b]);
      if (n === 0) cands.push({ a, b, n, len, to: name });
    }
  }
}
console.log('zero-building candidates', cands.length);
const best: any[] = [];
for (const to of ['diz', 'bz', 'kg', 'tar']) {
  const cs = cands.filter(c => c.to === to);
  let top: any = null;
  for (const c of cs.slice(0, 400)) {
    const r = evaluate(B, G, [{ pts: [c.a, c.b] }], base);
    const gain = base.crossBlock - r.crossBlock;
    if (!top || gain > top.gain) top = { ...c, gain, r };
  }
  if (top) { best.push(top); console.log(to, 'gain cross', (top.gain * 60).toFixed(0), 's len', top.len.toFixed(0), 'a', top.a.map((x: number) => x.toFixed(1)), 'b', top.b.map((x: number) => x.toFixed(1)), 'gainers', top.r.gainers); }
}
