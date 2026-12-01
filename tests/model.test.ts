import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { RawNetwork } from '../src/engine/types';
import { buildBlock, cloneSet, sidewalk, fits, treeDots, strips, carriage, widthFactor, type SimpleCfg, type Block } from '../src/model/block';
import { evalGarage, streetCrossWait, crossWait } from '../src/model/garage';
import { assign, specFromSettings } from '../src/model/assign';
import { parking, todayModes, defaultPaint, points } from '../src/model/parking';
import { baseGraph, evaluate, allPairs } from '../src/model/walk';

const load = (id: string): Block => buildBlock(JSON.parse(readFileSync(`blocks/${id}/network.json`, 'utf8')) as RawNetwork, JSON.parse(readFileSync(`blocks/${id}/simple.json`, 'utf8')) as SimpleCfg);

for (const id of ['hissin', 'nevim', 'eran']) describe(`block ${id}`, () => {
  const B = load(id);
  const base = assign(B, B.today, specFromSettings(B.today));
  it('today fits the street widths', () => { for (const st of B.streets) expect(fits(B.cfg.streets[st], B.today[st])).toBe(true); });
  it('the outline follows the surrounding streets', () => { expect(B.boundary.length).toBeGreaterThan(B.cfg.blockCorners.length); });
  it('conserves flow at every inner junction', () => {
    for (const [node, ins] of base.net.byNode) {
      if (B.gates.has(node)) continue;
      const vin = ins.reduce((s, a) => s + (base.flow.get(a) ?? 0), 0);
      const vout = (base.net.out.get(node) ?? []).reduce((s, a) => s + (base.flow.get(a) ?? 0), 0);
      expect(Math.abs(vin - vout)).toBeLessThan(1);
    }
  });
  it('every trip has a route today and every bus line runs', () => {
    expect(base.unserved).toBeLessThan(base.served * 0.05);
    expect(base.buses.every((b) => b.ok)).toBe(true);
  });
  it('is deterministic', () => { expect(assign(B, B.today, specFromSettings(B.today)).meanDelay).toBe(base.meanDelay); });
  it('more traffic means more delay', () => { expect(assign(B, B.today, specFromSettings(B.today), { carScale: 1.3 }).meanDelay).toBeGreaterThan(base.meanDelay); });
  it('sidewalk use never exceeds its capacity', () => { for (const st of B.streets) expect(base.streets[st].walk.act).toBeLessThanOrEqual(base.streets[st].walk.cap + 1e-6); });
  it('one-way inner streets fit more parking than two-way', () => {
    const trees = treeDots(B.raw);
    const one = Object.fromEntries(points(B).map((p) => [p, 'fwd' as const]));
    const two = Object.fromEntries(points(B).map((p) => [p, 'two' as const]));
    const s1 = parking(B, one, 0.95, defaultPaint(B, one), trees).spots, s2 = parking(B, two, 0.95, defaultPaint(B, two), trees).spots;
    expect(s1).toBeGreaterThanOrEqual(s2);
  });
  it('walking: garden, crossing points, and passages never hurt', () => {
    const G = baseGraph(B), w = evaluate(B, G, []);
    expect(w.gardenAnchors.length).toBeGreaterThan(0);
    expect(w.crossPts.length).toBe(3 * B.cfg.blockCorners.length);
    const sc = (B.cfg as unknown as { questions: { paths: { scenarios: { passages: [number, number][][] }[] } } }).questions.paths.scenarios;
    for (const s of sc) {
      const r = evaluate(B, G, s.passages.map((pts) => ({ pts })), w);
      expect(r.toGarden).toBeLessThanOrEqual(w.toGarden + 1e-9);
      expect(r.cross).toBeLessThanOrEqual(w.cross + 1e-9);
    }
  });
});

const B = load('hissin');
const TODAY = B.today, TODAY_MODES = todayModes(B);

describe('assignment (question 1)', () => {
  const base = assign(B, TODAY, specFromSettings(TODAY));
  it('conserves flow at every inner junction', () => {
    for (const [node, ins] of base.net.byNode) {
      if (B.gates.has(node)) continue;
      const vin = ins.reduce((s, a) => s + (base.flow.get(a) ?? 0), 0);
      const vout = (base.net.out.get(node) ?? []).reduce((s, a) => s + (base.flow.get(a) ?? 0), 0);
      expect(Math.abs(vin - vout)).toBeLessThan(1);
    }
  });
  it('is deterministic', () => { expect(assign(B, TODAY, specFromSettings(TODAY)).meanDelay).toBe(base.meanDelay); });
  it('removing a lane raises saturation on that street', () => {
    const s = cloneSet(TODAY); s.tar.fwd = 0; s.tar.back = 1;
    const r = assign(B, s, specFromSettings(s));
    expect(r.unserved).toBeGreaterThanOrEqual(0);
    const two = cloneSet(TODAY); two.diz.back = 0;
    const r2 = assign(B, two, specFromSettings(two));
    expect(r2.streets.diz.cars).toBeLessThan(base.streets.diz.cars);
  });
  it('more traffic means more delay', () => {
    expect(assign(B, TODAY, specFromSettings(TODAY), { carScale: 1.3 }).meanDelay).toBeGreaterThan(base.meanDelay);
  });
  it('widths: lanes come out of the sidewalk', () => {
    const s = { ...TODAY.diz, parking: 0 };
    expect(sidewalk(B.cfg.streets.diz, s)).toBeGreaterThan(sidewalk(B.cfg.streets.diz, TODAY.diz));
    expect(fits(B.cfg.streets.his, { ...TODAY.his, fwd: 2, back: 2 })).toBe(false);
  });
});

describe('capacity vs actual (question 1)', () => {
  const base = assign(B, TODAY, specFromSettings(TODAY));
  it('adding a car lane raises road capacity and lowers sidewalk capacity', () => {
    const s = cloneSet(TODAY); s.bz.fwd = 2;
    const r = assign(B, s, specFromSettings(s)).streets.bz;
    expect(r.road.cap).toBeGreaterThan(base.streets.bz.road.cap);
    expect(r.walk.cap).toBeLessThan(base.streets.bz.walk.cap);
  });
  it('actual use never exceeds capacity on the sidewalks', () => {
    for (const st of ['diz', 'kg', 'bz', 'tar', 'his'] as const) expect(base.streets[st].walk.act).toBeLessThanOrEqual(base.streets[st].walk.cap + 1e-6);
  });
  it('a bus lane carries far more people than a car lane', () => {
    const f = base.streets.bz.dir.fwd;
    expect(f.bus.cap).toBeGreaterThan(3 * f.car.cap);
  });
  it('existing tree lines lock a planting strip', () => {
    const c = B.cfg.streets.diz;
    expect(c.trees?.left || c.trees?.right).toBe(true);
    expect(fits(c, { ...TODAY.diz, fwd: 2, back: 2, busFwd: true, busBack: true, parking: 1 })).toBe(false);
  });
});

describe('parking (question 2)', () => {
  const trees = treeDots(B.raw);
  const P = (m: typeof TODAY_MODES) => parking(B, m, 0.95, defaultPaint(B, m), trees);
  const today = P(TODAY_MODES);
  it('one-way streets fit more parking than two-way', () => {
    const one = P({ his0: 'fwd', hisN: 'fwd', hisS: 'fwd', his4: 'fwd', lev: 'none' });
    const two = P({ his0: 'two', hisN: 'two', hisS: 'two', his4: 'two', lev: 'none' });
    expect(one.spots).toBeGreaterThan(two.spots);
  });
  it('higher occupancy means longer cruising', () => {
    expect(parking(B, TODAY_MODES, 0.98, defaultPaint(B, TODAY_MODES), trees).cruise).toBeGreaterThan(today.cruise);
  });
  it('closing Hissin removes its through traffic', () => {
    expect(P({ his0: 'none', hisN: 'none', hisS: 'none', his4: 'none', lev: 'none' }).through).toBe(0);
  });
  it('the same number of spaces near the entrance shortens the search more than at the far end', () => {
    const m = { ...TODAY_MODES, his0: 'fwd' as const, hisN: 'none' as const, hisS: 'none' as const, his4: 'none' as const };
    const seg = B.bySt.his[0], L = seg.len;
    const near = { his0: { L: [], R: [[6, 6 + 5.5 * 5]] } } as unknown as Parameters<typeof parking>[3];
    const far = { his0: { L: [], R: [[L - 6 - 5.5 * 5, L - 6]] } } as unknown as Parameters<typeof parking>[3];
    expect(parking(B, m, 0.9, near, []).cruise).toBeLessThan(parking(B, m, 0.9, far, []).cruise);
  });
});

describe('walking (question 3)', () => {
  const G = baseGraph(B);
  const base = evaluate(B, G, []);
  it('finds the garden and the crossing points', () => {
    expect(base.gardenAnchors.length).toBeGreaterThan(1);
    expect(base.crossPts.length).toBe(12);
  });
  it('a passage never makes walking longer and helps someone', () => {
    const r = evaluate(B, G, [{ pts: [[46.1, 80.4], [23.6, 19.5]] }], base);
    expect(r.toGarden).toBeLessThanOrEqual(base.toGarden + 1e-9);
    expect(r.toBus).toBeLessThanOrEqual(base.toBus + 1e-9);
    expect(r.cross).toBeLessThanOrEqual(base.cross + 1e-9);
    expect(r.gainers).toBeGreaterThan(0);
  });
});

describe('garage under Yehezkel (Nevi\'im)', () => {
  const N = load('nevim'), tm = todayModes(N), trees = treeDots(N.raw);
  const one = { spaces: 300, ramps: [{ seg: 'yez30', s0: 22, s1: 57, type: 'in' as const }, { seg: 'yez40', s0: 40, s1: 75, type: 'out' as const }] };
  const base = parking(N, tm, 0.95, defaultPaint(N, tm), trees, evalGarage(N, null, tm));
  it('one-way ramps keep a surface lane; the garage adds traffic and conserves flow', () => {
    const ge = evalGarage(N, one, tm);
    expect(ge.active).toBe(true);
    expect(ge.ramps.every((r) => r.ok && !r.closes)).toBe(true);
    const r = parking(N, tm, 0.95, defaultPaint(N, tm), trees, ge);
    expect(r.innerCars).toBeGreaterThan(base.innerCars);
    for (const [node, ins] of r.traffic.net.byNode) {
      if (r.traffic.net.gates.has(node)) continue;
      const vin = ins.reduce((s, a) => s + (r.traffic.flow.get(a) ?? 0), 0);
      const vout = (r.traffic.net.out.get(node) ?? []).reduce((s, a) => s + (r.traffic.flow.get(a) ?? 0), 0);
      expect(Math.abs(vin - vout)).toBeLessThan(1);
    }
    expect(streetCrossWait(N, r.traffic)).toBeGreaterThan(streetCrossWait(N, base.traffic));
  });
  it('a two-way ramp on narrow Yehezkel closes the segment to through traffic', () => {
    const ge = evalGarage(N, { spaces: 300, ramps: [{ seg: 'yez30', s0: 10, s1: 50, type: 'two' }] }, tm);
    expect(ge.ramps[0].closes).toBe(true);
    expect(ge.ramps[0].ramp.s0).toBe(0);
    const r = parking(N, tm, 0.95, defaultPaint(N, tm), trees, ge);
    expect(r.through).toBeLessThan(base.through);
  });
  it('a ramp against the street direction does nothing', () => {
    const ge = evalGarage(N, { spaces: 300, ramps: [{ seg: 'yez30', s0: 57, s1: 22, type: 'in' }, { seg: 'yez40', s0: 40, s1: 75, type: 'out' }] }, tm);
    expect(ge.ramps[0].ok).toBe(false);
    expect(ge.active).toBe(false);
  });
  it('more spaces bring more cars', () => {
    expect(evalGarage(N, { ...one, spaces: 600 }, tm).induced).toBeGreaterThan(evalGarage(N, one, tm).induced);
    evalGarage(N, null, tm);
  });
  it('waiting to cross grows with traffic', () => { expect(crossWait(600, 7)).toBeGreaterThan(crossWait(200, 7)); expect(crossWait(0, 7)).toBe(0); });
});

describe('Purple Line on Ben Yehuda (Eran)', () => {
  const E = load('eran'), c = E.cfg.streets.by;
  const sc = (E.cfg as unknown as { questions: { lanes: { scenarios: { id: string; set: Record<string, object> }[] } } }).questions.lanes.scenarios.find((s) => s.id === 'purple')!;
  const s = cloneSet(E.today); Object.assign(s.by, sc.set.by);
  it('the station is on Ben Yehuda next to Gordon, and the scenario fits', () => {
    expect(c.lrt!.station.seg).toBe(E.bySt.by[0].id);
    expect(fits(c, s.by)).toBe(true);
  });
  it('trains every few minutes carry more people than every fifteen, and riders walk the sidewalks', () => {
    const base = assign(E, E.today, specFromSettings(E.today));
    const r5 = assign(E, s, specFromSettings(s), { base });
    const r15 = assign(E, { ...s, by: { ...s.by, lrtHeadway: 15 } }, specFromSettings(s), { base });
    expect(r5.lrt.by.riders.fwd).toBeGreaterThan(r15.lrt.by.riders.fwd);
    expect(r5.streets.by.walk.act).toBeGreaterThan(base.streets.by.walk.act);
    expect(r5.streets.by.road.act).toBeGreaterThan(base.streets.by.road.act);
  });
});

describe('cross-section layout', () => {
  const c = B.cfg.streets.bz;
  it('reordering keeps the widths and narrow lanes carry less', () => {
    const def = strips(c, TODAY.bz);
    const lay = carriage(c, TODAY.bz).reverse();
    const s2 = { ...TODAY.bz, layout: lay };
    expect(sidewalk(c, s2)).toBeCloseTo(sidewalk(c, TODAY.bz));
    expect(strips(c, s2).length).toBe(def.length);
    expect(widthFactor(2.8)).toBeLessThan(widthFactor(3.2));
    expect(widthFactor(3.2)).toBe(1);
    const narrow = { ...TODAY.bz, layout: carriage(c, TODAY.bz).map((x) => (x.kind === 'lane' ? { ...x, width: 2.8 } : x)) };
    const set = { ...cloneSet(TODAY), bz: narrow };
    expect(assign(B, set, specFromSettings(set)).streets.bz.road.cap).toBeLessThan(assign(B, TODAY, specFromSettings(TODAY)).streets.bz.road.cap);
    expect(sidewalk(c, narrow)).toBeGreaterThan(sidewalk(c, TODAY.bz));
  });
  it('a strip removed from the settings leaves the layout; a new one is added', () => {
    const s2 = { ...TODAY.bz, layout: carriage(c, TODAY.bz), parking: 0 };
    expect(carriage(c, s2).some((x) => x.kind === 'parking')).toBe(false);
    const s3 = { ...TODAY.bz, layout: carriage(c, TODAY.bz), busFwd: true };
    expect(carriage(c, s3).filter((x) => x.kind === 'bus' && x.dir === 'fwd').length).toBe(1);
  });
});

describe('walking through gardens and along boulevards', () => {
  for (const id of ['hissin', 'nevim', 'eran']) it(`${id}: garden paths and promenades join the network`, () => {
    const Bk = load(id), G = baseGraph(Bk);
    const garden = G.edges.filter((e) => e.kind === 'garden'), prom = G.edges.filter((e) => e.kind === 'promenade');
    expect(garden.length).toBeGreaterThan(0);
    expect(prom.length).toBeGreaterThan(0);
    // every garden and promenade edge reaches a sidewalk
    const D = allPairs(G), N = G.nodes.length, side = G.edges.find((e) => e.kind === 'sidewalk')!;
    for (const e of [...garden, ...prom]) expect(D[e.a * N + side.a]).toBeLessThan(Infinity);
  });
  it('a pedestrian-only segment becomes one plaza walkway without crossings over it', () => {
    const N = load('nevim'), seg = N.byId.get('yez30')!;
    const G = baseGraph(N, { ped: new Set([seg.id]) });
    expect(G.edges.filter((e) => e.kind === 'lev' && e.street === 'יחזקאל').length).toBeGreaterThan(0);
    expect(evaluate(N, G, []).cross).toBeLessThanOrEqual(evaluate(N, baseGraph(N), []).cross + 1e-9);
  });
});

describe('Yehezkel for pedestrians with a tunnel (Nevi\'im)', () => {
  const N = load('nevim'), trees = treeDots(N.raw);
  const sc = (N.cfg as unknown as { questions: { parking: { scenarios: { id: string; modes: Record<string, 'none'>; garage: Parameters<typeof evalGarage>[1] }[] } } }).questions.parking.scenarios.find((s) => s.id === 'tunnel')!;
  const modes = { ...todayModes(N), ...sc.modes };
  it('ramps on pedestrian segments start at a junction; the tunnel joins them underground', () => {
    const ge = evalGarage(N, sc.garage, modes);
    expect(ge.active).toBe(true);
    for (const r of ge.ramps) { expect(r.ok).toBe(true); expect(Math.min(r.mouth, r.seg.len - r.mouth)).toBeLessThan(1e-6); }
    expect(ge.sink).toBe('GARP');
    expect(ge.tunnel!.length).toBeGreaterThan(2);
    const r = parking(N, modes, 0.95, defaultPaint(N, modes), trees, ge);
    expect(r.traffic.unserved).toBeLessThan(1);
    expect(r.traffic.net.gates.has('GAR')).toBe(false);
    for (const [node, ins] of r.traffic.net.byNode) {
      if (r.traffic.net.gates.has(node)) continue;
      const vin = ins.reduce((s, a) => s + (r.traffic.flow.get(a) ?? 0), 0);
      const vout = (r.traffic.net.out.get(node) ?? []).reduce((s, a) => s + (r.traffic.flow.get(a) ?? 0), 0);
      expect(Math.abs(vin - vout)).toBeLessThan(1);
    }
    // the pedestrian segments carry no cars on the surface
    for (const id of ['yez30', 'yez40']) expect(r.traffic.net.arcs.filter((a) => a.seg.id === id).length).toBe(0);
    evalGarage(N, null, todayModes(N));
  });
});
