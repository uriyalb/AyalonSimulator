import raw from '../blocks/hissin/network.json';
import cfg from '../blocks/hissin/config.json';
import { buildModel } from '../src/engine/network';
import { Sim } from '../src/engine/sim';
import { DEFAULT_DEMAND } from '../src/engine/types';
import type { RawNetwork, BlockConfig } from '../src/engine/types';

const C = cfg as unknown as BlockConfig;
const sc = C.scenarios[+(process.argv[2] ?? 0)];
const m = buildModel(raw as unknown as RawNetwork, C, sc, DEFAULT_DEMAND);
console.log('nodes', m.nodes.length, 'links', m.links.length, 'lanes', m.lanes.length, 'dlinks', m.dlinks.length, 'moves', m.moves.length, 'pedNodes', m.pedNodes.length, 'pedEdges', m.pedEdges.length);
console.log('signals', m.nodes.filter(n => n.signal).map(n => `${n.id} C=${n.signal!.cycle} ph=${n.signal!.phases.map(p => p.arms.map(a => a.link.name).join('+') + ':' + p.green).join(' | ')}`));
console.log('warnings', m.warnings);
const t0 = Date.now();
const sim = new Sim(m, { ...DEFAULT_DEMAND }, 1);
console.log('gates', sim.gateVeh.map(g => g.node.id + ':' + g.rate).join(' '), 'bus', sim.busRoutes.map(b => b.name + ' stops ' + b.stops.length).join(', '), 'anchors', sim.anchors.length);
const T = +(process.argv[3] ?? 1800);
for (let i = 0; i < 300 / 0.1; i++) sim.step();
sim.resetStats();
for (let i = 0; i < T / 0.1; i++) {
  sim.step();
  if (i % 3000 === 0) console.log(`t=${sim.t.toFixed(0)} outside=${sim.outside()} veh=${sim.vehs.length} parked=${sim.parked.length} peds=${sim.peds.length} fail=${sim.spawnFail}`);
}
console.log('wall ms', Date.now() - t0);
const h = sim.hours();
console.log('trips', sim.trips, 'mean delay', (sim.trips.delay / Math.max(1, sim.trips.veh)).toFixed(1));
for (const [d, st] of sim.dl) if (st.veh) console.log(d.id, d.link.name, (st.veh / h).toFixed(0), 'veh/h', (st.persons / h).toFixed(0), 'pers/h bus', st.bus, 'bike', st.bike, 'tt', (st.tSum / Math.max(1, st.n)).toFixed(1), 'free', d.ttFree.toFixed(1));
for (const [n, st] of sim.node) if (st.n) console.log('node', n.id, n.name ?? '', 'delay/veh', (st.delay / st.n).toFixed(1), 'n', st.n, 'blocked', st.blockedBox);
for (const [e, st] of sim.cw) if (st.n) console.log('cw', e.arm!.node.id, e.arm!.link.name, 'wait', (st.wait / st.n).toFixed(1), 'n', st.n, 'maxQ', st.maxQueue);
const worst = [...sim.edge].filter(([e]) => e.kind !== 'crosswalk').sort((a, b) => b[1].rhoMax - a[1].rhoMax).slice(0, 6);
for (const [e, st] of worst) console.log('edge', e.link?.name, e.side, 'eff', e.eff.toFixed(1), 'passes/h', (st.passes / h).toFixed(0), 'rhoMax', st.rhoMax.toFixed(2), 'avgPeds', (st.pedSec / (sim.t - sim.statT0)).toFixed(1));
const stuck = sim.vehs.filter(v => v.stoppedT > 60);
console.log('stuck>60s', stuck.length, stuck.slice(0, 8).map(v => `${v.cls}@${v.lane?.id ?? v.mv?.id} next=${v.next?.id ?? '-'} wait=${v.waitT.toFixed(0)}`));
// diagnose blocked vehicles at stop lines
import { armState } from '../src/engine/network';
function why(v: any) {
  const mv = v.next; const lane = v.lane; const d = lane.poly.len - v.s;
  if (!mv) return `no next (route next ${v.route[v.ri + 1]?.id}) lane ${lane.id} moves ${lane.moves.map((x: any) => x.to.id).join(',')}`;
  const n = mv.node, r: string[] = [];
  if (n.signal) r.push('sig=' + armState(n.signal, mv.inArm, sim.t));
  for (const c of mv.conflicts) for (const o of c.veh) if (o.s < c.poly.len - 1.5) r.push(`boxveh ${o.cls}#${o.id} on ${c.id} s=${o.s.toFixed(1)} v=${o.v.toFixed(1)}`);
  for (const cw of mv.crosswalks) for (const p of cw.peds) if (p.s > 1.5 && p.s < cw.poly.len - 1.5) { r.push('ped'); break; }
  for (const c of mv.conflicts) { if (!sim.yieldsTo(mv, c)) continue; const L = c.from; for (const o of L.veh.slice(0, 3)) if (o.next === c) r.push(`yield ${o.cls}#${o.id} d=${(L.poly.len - o.s).toFixed(1)} v=${o.v.toFixed(1)}`); }
  const tl = mv.to, last = tl.veh[tl.veh.length - 1];
  r.push(`room ${(last ? last.s - last.len : tl.poly.len).toFixed(1)} tl.len ${tl.poly.len.toFixed(1)} tlveh ${tl.veh.length}`);
  return `d=${d.toFixed(1)} ${mv.id} ${mv.turn} :: ${r.join(' ; ')}`;
}
for (const v of sim.vehs.filter((v: any) => v.lane && v.stoppedT > 30 && v.lane.veh[0] === v).slice(0, 25)) console.log(v.cls, v.id, why(v));
for (const v of sim.vehs.filter((v: any) => v.cls === 'bus' && v.stoppedT > 20)) console.log('bus', v.id, v.lane?.id, 's', v.s.toFixed(1), 'len', v.lane?.poly.len.toFixed(1), 'dwell', v.dwell.toFixed(1), 'stops', JSON.stringify(v.stops.map((x: any) => [x.dir.id, x.s.toFixed(1)])), 'route', v.route.map((d: any) => d.id).join(' '), 'ri', v.ri);
for (const [n, g] of sim.gateStats) console.log('gate', n.id, JSON.stringify(g));
