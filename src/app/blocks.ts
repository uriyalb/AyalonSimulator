// The blocks the app knows about. The small config files load with the app; each block's map
// (network.json, a few hundred KB) loads only when it is needed.
import hissinCfg from '../../blocks/hissin/simple.json';
import nevimCfg from '../../blocks/nevim/simple.json';
import eranCfg from '../../blocks/eran/simple.json';
import hissinArea from '../../blocks/hissin/block.json';
import nevimArea from '../../blocks/nevim/block.json';
import eranArea from '../../blocks/eran/block.json';
import type { RawNetwork } from '../engine/types';
import { buildBlock, type Block, type SimpleCfg, type Footways } from '../model/block';

/** Where the block is (lon/lat): its outline, for the city map of the pickers. */
export interface BlockArea { bbox: number[]; boundaryPolygon: [number, number][] }
export interface BlockEntry { id: string; cfg: SimpleCfg; area: BlockArea; load: () => Promise<RawNetwork> }

export const BLOCKS: BlockEntry[] = [
  { id: 'hissin', cfg: hissinCfg as unknown as SimpleCfg, area: hissinArea as unknown as BlockArea, load: () => import('../../blocks/hissin/network.json').then((m) => m.default as unknown as RawNetwork) },
  { id: 'nevim', cfg: nevimCfg as unknown as SimpleCfg, area: nevimArea as unknown as BlockArea, load: () => import('../../blocks/nevim/network.json').then((m) => m.default as unknown as RawNetwork) },
  { id: 'eran', cfg: eranCfg as unknown as SimpleCfg, area: eranArea as unknown as BlockArea, load: () => import('../../blocks/eran/network.json').then((m) => m.default as unknown as RawNetwork) },
];

// optional OSM garden footways (data-pipeline/fetch_osm_paths.py); missing files fall back to generated paths
const footways = import.meta.glob('../../blocks/*/paths.json', { import: 'default' }) as Record<string, () => Promise<Footways>>;
const cache = new Map<string, Promise<Block>>();
export function getBlock(id: string): Promise<Block> {
  let p = cache.get(id);
  if (!p) {
    const e = BLOCKS.find((b) => b.id === id)!;
    const fw = footways[`../../blocks/${id}/paths.json`];
    p = Promise.all([e.load(), fw ? fw() : Promise.resolve(undefined)]).then(([raw, f]) => buildBlock(raw, e.cfg, f));
    cache.set(id, p);
  }
  return p;
}
