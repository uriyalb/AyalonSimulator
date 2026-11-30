// Headless sweep: every scenario x demand level x seed. Prints a table and writes results/<block>-sweep.json.
// Usage: npx tsx scripts/sweep.ts [minutes=30] [seeds=3]
import { writeFileSync, mkdirSync } from 'node:fs';
import raw from '../blocks/hissin/network.json';
import cfg from '../blocks/hissin/config.json';
import { buildModel } from '../src/engine/network';
import { Sim, DT } from '../src/engine/sim';
import { summarize } from '../src/engine/metrics';
import { DEFAULT_DEMAND, type BlockConfig, type RawNetwork } from '../src/engine/types';

const C = cfg as unknown as BlockConfig, R = raw as unknown as RawNetwork;
const minutes = +(process.argv[2] ?? 30), seeds = +(process.argv[3] ?? 3);
const levels = [0.8, 1.0, 1.2];
const out: Record<string, unknown>[] = [];
for (const sc of C.scenarios) for (const carScale of levels) {
  const runs: Record<string, number | string | undefined>[] = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const d = { ...DEFAULT_DEMAND, carScale };
    const sim = new Sim(buildModel(R, C, sc, d), d, seed);
    for (let i = 0; i < 600 / DT; i++) sim.step();
    sim.resetStats();
    for (let i = 0; i < (minutes * 60) / DT; i++) sim.step();
    const s = summarize(sim);
    runs.push({ persons: s.personsPerHour, walk: s.byMode.walk, delay: s.vehDelay, outside: s.outside, crossWait: s.crossWait, worstNode: s.worstNode?.name, worstLos: s.worstNode?.los });
  }
  const avg = (k: string) => runs.reduce((a, r) => a + (r as Record<string, number>)[k], 0) / runs.length;
  const rng = (k: string) => [Math.min(...runs.map((r) => (r as Record<string, number>)[k])), Math.max(...runs.map((r) => (r as Record<string, number>)[k]))];
  const row = { scenario: sc.id, carScale, persons: avg('persons'), delay: avg('delay'), delayRange: rng('delay'), outside: avg('outside'), crossWait: avg('crossWait'), runs };
  out.push(row);
  console.log(`${sc.name.padEnd(28)} cars x${carScale.toFixed(1)}  people/h ${avg('persons').toFixed(0).padStart(6)}  car delay ${avg('delay').toFixed(0).padStart(4)}s [${rng('delay').map((x) => x.toFixed(0)).join('-')}]  outside ${avg('outside').toFixed(0).padStart(4)}  crossing wait ${avg('crossWait').toFixed(0)}s`);
}
mkdirSync('results', { recursive: true });
writeFileSync(`results/${C.id}-sweep.json`, JSON.stringify({ minutes, seeds, levels, date: new Date().toISOString(), rows: out }, null, 2));
