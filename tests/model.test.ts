import { describe, it, expect } from 'vitest';
import raw from '../blocks/hissin/network.json';
import cfg from '../blocks/hissin/simple.json';
import type { RawNetwork } from '../src/engine/types';
import { buildBlock, TODAY, cloneSet, sidewalk, fits, type SimpleCfg } from '../src/model/block';
import { assign, specFromSettings } from '../src/model/assign';
import { parking, TODAY_MODES } from '../src/model/parking';
import { baseGraph, evaluate } from '../src/model/walk';

const B = buildBlock(raw as unknown as RawNetwork, cfg as unknown as SimpleCfg);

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

describe('parking (question 2)', () => {
  const today = parking(B, TODAY_MODES, 0.95);
  it('one-way streets fit more parking than two-way', () => {
    const one = parking(B, { his0: 'fwd', his1: 'fwd', his2: 'fwd', his3: 'fwd', lev: 'none' }, 0.95);
    const two = parking(B, { his0: 'two', his1: 'two', his2: 'two', his3: 'two', lev: 'none' }, 0.95);
    expect(one.spots).toBeGreaterThan(two.spots);
  });
  it('higher occupancy means longer cruising', () => {
    expect(parking(B, TODAY_MODES, 0.98).cruise).toBeGreaterThan(today.cruise);
  });
  it('closing Hissin removes its through traffic', () => {
    expect(parking(B, { his0: 'none', his1: 'none', his2: 'none', his3: 'none', lev: 'none' }, 0.95).through).toBe(0);
  });
});

describe('walking (question 3)', () => {
  const G = baseGraph(B);
  const base = evaluate(B, G, []);
  it('a passage never makes walking longer and shortens crossing the block', () => {
    const r = evaluate(B, G, [{ pts: [[-5.4, 25.9], [4.0, 91.4]] }], base);
    expect(r.crossBlock).toBeLessThan(base.crossBlock);
    expect(r.toBus).toBeLessThanOrEqual(base.toBus + 1e-9);
    expect(r.toPoi).toBeLessThanOrEqual(base.toPoi + 1e-9);
    expect(r.wg.passages[0].buildings).toBe(0);
  });
});
