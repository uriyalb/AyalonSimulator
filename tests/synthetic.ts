// Synthetic networks for engine tests.
import type { RawNetwork, RawLink, BlockConfig, StreetConfig } from '../src/engine/types';
import { DEFAULT_DEMAND } from '../src/engine/types';

function link(id: string, a: string, b: string, pa: [number, number], pb: [number, number], name: string, kivun = 0): RawLink {
  return { id, a, b, name, code: 0, type: 'רחוב', kivun, pts: [pa, pb], length: Math.hypot(pb[0] - pa[0], pb[1] - pa[1]), rowWidth: 20,
    frontage: { left: 10, right: 10 }, trees: { left: 0, right: 0 }, businesses: { left: 0, right: 0 }, addresses: 0 };
}

/** A 4-arm cross: east-west "Main" (arms of length L), north-south "Side". */
export function cross(L = 200, signal = true): RawNetwork {
  const nodes = [
    { id: 'C', p: [0, 0] as [number, number], gate: false },
    { id: 'W', p: [-L, 0] as [number, number], gate: true }, { id: 'E', p: [L, 0] as [number, number], gate: true },
    { id: 'S', p: [0, -L] as [number, number], gate: true }, { id: 'N', p: [0, L] as [number, number], gate: true },
  ];
  const links = [
    link('LW', 'W', 'C', [-L, 0], [0, 0], 'Main'), link('LE', 'C', 'E', [0, 0], [L, 0], 'Main'),
    link('LS', 'S', 'C', [0, -L], [0, 0], 'Side'), link('LN', 'C', 'N', [0, 0], [0, L], 'Side'),
  ];
  return { id: 'x', name: 'x', origin: [34.77, 32.07], view: [-L, -L, L, L], netPoly: [], boundary: [], nodes, links,
    signals: signal ? [{ node: 'C', name: 'C', controller: 1 }] : [], busStops: [], background: { buildings: [], green: [], streets: [] } };
}

const twoWay = (rank: number): StreetConfig => ({ rank, speed: 50, refBearing: 90, template: [
  { type: 'sidewalk', width: 3 }, { type: 'lane', width: 3.5, dir: 'back' }, { type: 'lane', width: 3.5, dir: 'fwd' }, { type: 'sidewalk', width: 3 }] });

export function crossConfig(over: Partial<BlockConfig> = {}): BlockConfig {
  const flat = new Array(24).fill(1);
  return {
    id: 'x', title: '', subtitle: '', exclude: [], streets: { Main: twoWay(3), Side: { ...twoWay(1), refBearing: 0 } }, bans: [], signals: {},
    gateVeh: {}, gatePed: {}, gateBike: {}, pois: [], busRoutes: [], profiles: { car: flat, ped: flat, bike: flat, bus: flat }, busLaneHours: [0, 0],
    scenarios: [{ id: 'base', name: 'base', short: 'base', description: '' }], fieldCheck: [], ...over,
  };
}
export const noPeds = { ...DEFAULT_DEMAND, pedScale: 0, bikeScale: 0, deliveriesPerHour: 0 };
