import raw from '../blocks/hissin/network.json';
import cfg from '../blocks/hissin/simple.json';
import { buildBlock, TODAY, cloneSet, type SimpleCfg } from '../src/model/block';
import { assign, specFromSettings } from '../src/model/assign';
const B = buildBlock(raw as any, cfg as unknown as SimpleCfg);
console.log(B.segs.map(s => `${s.id}:${s.len.toFixed(0)}`).join(' '));
let t = performance.now();
const base = assign(B, TODAY, specFromSettings(TODAY));
console.log('ms', (performance.now() - t).toFixed(1));
const show = (r: any, label: string) => {
  console.log('==', label, 'served', r.served.toFixed(0), 'unserved', r.unserved.toFixed(0), 'meanDelay', r.meanDelay.toFixed(1), 'people', r.totalPeople.toFixed(0));
  for (const [k, v] of Object.entries(r.streets) as any) console.log(' ', k, 'cars', v.cars.toFixed(0), 'busRiders', v.busRiders.toFixed(0), 'bikes', v.bikes.toFixed(0), 'peds', v.peds, 'walk', v.walk.toFixed(1), v.walkLos, 'maxX', v.maxX.toFixed(2), 'people', v.people.toFixed(0));
  for (const c of r.corners) console.log('  corner', c.node, c.name, c.delay.toFixed(1), c.los, c.maxX.toFixed(2));
  for (const b of r.buses) console.log('  bus', b.name, b.ok, b.time.toFixed(0), b.riders.toFixed(0));
};
show(base, 'today');
const s2 = cloneSet(TODAY); s2.diz.parking = 0; show(assign(B, s2, specFromSettings(s2), { base }), 'diz no parking');
const s3 = cloneSet(TODAY); s3.bz.busFwd = false; s3.bz.busBack = false; s3.bz.fwd = 2; s3.bz.back = 2; show(assign(B, s3, specFromSettings(s3), { base }), 'bz bus->car');
const s4 = cloneSet(TODAY); s4.his.fwd = 0; s4.his.parking = 0; show(assign(B, s4, specFromSettings(s4), { base }), 'his closed');
