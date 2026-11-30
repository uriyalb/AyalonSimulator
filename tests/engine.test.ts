import { describe, it, expect } from 'vitest';
import { buildModel, armState } from '../src/engine/network';
import { Sim } from '../src/engine/sim';
import { cross, crossConfig, noPeds } from './synthetic';

describe('signalised saturation flow', () => {
  it('discharges a standing queue at roughly 1700-2000 veh/h of green per lane', () => {
    const cfg = crossConfig({ bans: ['LW>C>LN', 'LW>C>LS'], gateVeh: { W: 3000, E: 0, S: 0, N: 0 }, gateBike: { W: 0, E: 0, S: 0, N: 0 }, signals: { C: { cycle: 60, phases: [{ arms: ['LW', 'LE'], green: 25 }, { arms: ['LS', 'LN'], green: 25 }] } } });
    const m = buildModel(cross(), cfg, cfg.scenarios[0], noPeds);
    const sim = new Sim(m, noPeds, 3);
    const C = m.byId.get('C')!;
    const westArm = C.arms.find((a) => a.link.id === 'LW')!;
    // all W traffic goes straight east: count crossings of the node during green
    for (let i = 0; i < 1200; i++) sim.step();
    let passed = 0, greenT = 0;
    const before = sim.node.get(C)!.n;
    for (let i = 0; i < 6000; i++) { sim.step(); if (armState(C.signal!, westArm, sim.t) === 'G') greenT += 0.1; }
    passed = sim.node.get(C)!.n - before;
    const perGreenHour = (passed / greenT) * 3600;
    console.log('discharge veh/h of green', perGreenHour.toFixed(0), 'passed', passed);
    expect(perGreenHour).toBeGreaterThan(1500);
    expect(perGreenHour).toBeLessThan(2200);
  });
});

import { Sim as Sim2 } from '../src/engine/sim';
import raw from '../blocks/hissin/network.json';
import hcfg from '../blocks/hissin/config.json';
import { DEFAULT_DEMAND } from '../src/engine/types';
import type { BlockConfig, RawNetwork } from '../src/engine/types';
import { setWidth, addStrip, removeStrip } from '../src/ui/xsection';
import { losSpace, losSignal } from '../src/analytic/hcm';

describe('determinism', () => {
  it('same seed gives identical results', () => {
    const C = hcfg as unknown as BlockConfig;
    const run = () => {
      const s = new Sim2(buildModel(raw as unknown as RawNetwork, C, C.scenarios[0], DEFAULT_DEMAND), { ...DEFAULT_DEMAND }, 9);
      for (let i = 0; i < 3000; i++) s.step();
      return [s.vehs.length, s.peds.length, s.trips.veh, s.trips.peds, Math.round(s.trips.delay)];
    };
    expect(run()).toEqual(run());
  });
});

describe('pedestrians', () => {
  it('Weidmann speed falls with density', () => {
    const cfg = crossConfig();
    const s = new Sim(buildModel(cross(), cfg, cfg.scenarios[0], noPeds), noPeds, 1);
    expect(s.weidmann(0)).toBe(1);
    expect(s.weidmann(1)).toBeGreaterThan(s.weidmann(2));
    expect(s.weidmann(2)).toBeGreaterThan(s.weidmann(4));
    expect(s.weidmann(6)).toBeLessThan(0.1);
  });
  it('HCM LOS thresholds', () => {
    expect(losSpace(6)).toBe('A'); expect(losSpace(1)).toBe('E'); expect(losSpace(0.5)).toBe('F');
    expect(losSignal(9)).toBe('A'); expect(losSignal(60)).toBe('E'); expect(losSignal(100)).toBe('F');
  });
});

describe('cross-section editing keeps the right-of-way width', () => {
  const xs = [{ type: 'sidewalk' as const, width: 3 }, { type: 'lane' as const, width: 3.2, dir: 'ab' as const }, { type: 'lane' as const, width: 3.2, dir: 'ba' as const }, { type: 'sidewalk' as const, width: 3 }];
  const tot = (s: { width: number }[]) => Math.round(s.reduce((a, x) => a + x.width, 0) * 10) / 10;
  it('widening a lane takes from the sidewalk', () => { const o = setWidth(xs, 1, 3.6); expect(tot(o)).toBe(12.4); expect(o[0].width).toBeCloseTo(2.6); });
  it('adding and removing strips', () => { const a = addStrip(xs, 1, 'bikeLane'); expect(tot(a)).toBe(12.4); expect(a.length).toBe(5); const r = removeStrip(a, 2); expect(tot(r)).toBe(12.4); });
});

describe('routing', () => {
  it('respects turn bans', () => {
    const cfg = crossConfig({ bans: ['LW>C>LN'] });
    const m = buildModel(cross(), cfg, cfg.scenarios[0], noPeds);
    expect(m.moves.some((mv) => mv.inArm.link.id === 'LW' && mv.outArm.link.id === 'LN')).toBe(false);
    expect(m.moves.some((mv) => mv.inArm.link.id === 'LW' && mv.outArm.link.id === 'LS')).toBe(true);
  });
  it('one-way streets have lanes in one direction only', () => {
    const cfg = crossConfig();
    const sc = { id: 'x', name: 'x', short: 'x', description: '', streets: { Side: { oneway: 'ab' as const } } };
    const m = buildModel(cross(), cfg, sc, noPeds);
    expect(m.dlinks.filter((d) => d.link.name === 'Side' && d.motor.length).every((d) => d.dir === 'ab')).toBe(true);
  });
});

describe('demand responds', () => {
  it('more cars means more delay', () => {
    const C = hcfg as unknown as BlockConfig;
    const delay = (carScale: number) => {
      const d = { ...DEFAULT_DEMAND, carScale, pedScale: 0.5 };
      const s = new Sim2(buildModel(raw as unknown as RawNetwork, C, C.scenarios[0], d), d, 4);
      for (let i = 0; i < 9000; i++) s.step();
      return s.trips.delay / Math.max(1, s.trips.veh) + s.outside() * 10;
    };
    expect(delay(1.3)).toBeGreaterThan(delay(0.5));
  });
});
