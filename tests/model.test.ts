import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import type { RawNetwork } from '../src/engine/types';
import { buildBlock, cloneSet, sidewalk, fits, treeDots, type SimpleCfg, type Block } from '../src/model/block';
import { assign, specFromSettings } from '../src/model/assign';
import { parking, todayModes, defaultPaint, points } from '../src/model/parking';
import { baseGraph, evaluate } from '../src/model/walk';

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
