import raw from '../blocks/hissin/network.json';
import cfg from '../blocks/hissin/simple.json';
import { buildBlock, type SimpleCfg } from '../src/model/block';
import { parking, TODAY_MODES, type Mode, type PointId } from '../src/model/parking';
const B = buildBlock(raw as any, cfg as unknown as SimpleCfg);
const run = (label: string, m: Record<PointId, Mode>) => {
  const t = performance.now();
  const r = parking(B, m, 0.92);
  console.log(label, 'ms', (performance.now() - t).toFixed(0), 'spots', r.spots, 'single', r.singleEntry, 'unreach', (r.unreachable * 100).toFixed(0) + '%', 'cruise', r.cruise.toFixed(0), 'm', (r.cruiseTime / 60).toFixed(1), 'min giveUp', (r.giveUp * 100).toFixed(0) + '%', 'through', r.through.toFixed(0));
  console.log('   ', r.perSeg.map(x => `${x.id}:${x.spots}sp/${x.sides}s reach${x.reach} loop${x.loop?.toFixed(0)}`).join('  '));
};
run('today', TODAY_MODES);
run('all fwd', { his0: 'fwd', his1: 'fwd', his2: 'fwd', his3: 'fwd', lev: 'none' });
run('all back', { his0: 'back', his1: 'back', his2: 'back', his3: 'back', lev: 'none' });
run('lev in', { ...TODAY_MODES, lev: 'fwd' });
run('two-way all', { his0: 'two', his1: 'two', his2: 'two', his3: 'two', lev: 'none' });
