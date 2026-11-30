// The blocks the app knows about. The small config files load with the app; each block's map
// (network.json, a few hundred KB) loads only when it is needed.
import hissinCfg from '../../blocks/hissin/simple.json';
import nevimCfg from '../../blocks/nevim/simple.json';
import eranCfg from '../../blocks/eran/simple.json';
import type { RawNetwork } from '../engine/types';
import { buildBlock, type Block, type SimpleCfg } from '../model/block';

export interface BlockEntry { id: string; cfg: SimpleCfg; load: () => Promise<RawNetwork> }

export const BLOCKS: BlockEntry[] = [
  { id: 'hissin', cfg: hissinCfg as unknown as SimpleCfg, load: () => import('../../blocks/hissin/network.json').then((m) => m.default as unknown as RawNetwork) },
  { id: 'nevim', cfg: nevimCfg as unknown as SimpleCfg, load: () => import('../../blocks/nevim/network.json').then((m) => m.default as unknown as RawNetwork) },
  { id: 'eran', cfg: eranCfg as unknown as SimpleCfg, load: () => import('../../blocks/eran/network.json').then((m) => m.default as unknown as RawNetwork) },
];

const cache = new Map<string, Promise<Block>>();
export function getBlock(id: string): Promise<Block> {
  let p = cache.get(id);
  if (!p) {
    const e = BLOCKS.find((b) => b.id === id)!;
    p = e.load().then((raw) => buildBlock(raw, e.cfg));
    cache.set(id, p);
  }
  return p;
}
