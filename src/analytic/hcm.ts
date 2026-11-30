// Deterministic HCM-style checks computed from the flows the micro-simulation measured.
// They run beside the simulation so the two can be compared (and so a reader can see the formulas).
import type { Sim } from '../engine/sim';
import type { MNode, Arm } from '../engine/network';

export type LOS = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';

export function losSignal(d: number): LOS { return d <= 10 ? 'A' : d <= 20 ? 'B' : d <= 35 ? 'C' : d <= 55 ? 'D' : d <= 80 ? 'E' : 'F'; }
export function losUnsignal(d: number): LOS { return d <= 10 ? 'A' : d <= 15 ? 'B' : d <= 25 ? 'C' : d <= 35 ? 'D' : d <= 50 ? 'E' : 'F'; }
/** HCM walkway LOS from average space per pedestrian (m²/ped). */
export function losSpace(m2: number): LOS { return m2 > 5.6 ? 'A' : m2 > 3.7 ? 'B' : m2 > 2.2 ? 'C' : m2 > 1.4 ? 'D' : m2 > 0.75 ? 'E' : 'F'; }
/** HCM walkway LOS from unit flow (ped/min/m). */
export function losFlow(q: number): LOS { return q <= 16 ? 'A' : q <= 23 ? 'B' : q <= 33 ? 'C' : q <= 49 ? 'D' : q <= 75 ? 'E' : 'F'; }

export interface ApproachHCM {
  arm: Arm; name: string; lanes: number; width: number; v: number; s: number; g: number; C: number; c: number; X: number; d: number; los: LOS;
  factors: Record<string, number>;
}

/** Signalised approach capacity and control delay (HCM 2000/2010 simplified). */
export function signalHCM(sim: Sim, n: MNode): ApproachHCM[] {
  const sig = n.signal;
  if (!sig) return [];
  const h = sim.hours();
  const out: ApproachHCM[] = [];
  for (const arm of n.arms) {
    const lanes = arm.inLanes.filter((l) => l.kind === 'general' || (l.kind === 'bus' && !sim.busLaneActive));
    if (!lanes.length) continue;
    const dl = sim.laneDl.get(lanes[0])!;
    const st = sim.dl.get(dl)!;
    const vAll = st.veh / h - st.bike / h;
    const busH = st.bus / h;
    const v = Math.max(0, vAll - (sim.busLaneActive && arm.inLanes.some((l) => l.kind === 'bus') ? busH : 0));
    const N = lanes.length;
    const W = lanes.reduce((s, l) => s + l.width, 0) / N;
    const fw = Math.min(1.05, Math.max(0.85, 1 + (W - 3.65) / 9.14));
    const pHV = vAll > 0 ? (st.bus + st.delivery) / Math.max(1, st.veh - st.bike) : 0;
    const fhv = 1 / (1 + pHV);
    const curb = lanes[lanes.length - 1];
    const fp = curb.parkingRight ? Math.max(0.05, (N - 0.1 - (18 * 20) / 3600) / N) : 1;
    const stops = sim.stops.filter((s) => s.dl === dl && dl.len - s.s < 75).length;
    const fbb = stops && !arm.inLanes.some((l) => l.kind === 'bus') ? Math.max(0.05, (N - (14.4 * busH) / 3600) / N) : 1;
    // turning shares from the movements actually used
    let L = 0, R = 0, Tn = 0;
    for (const mv of sim.m.moves) if (mv.node === n && mv.inArm === arm && !mv.bike) { const k = mv.to.veh.length; void k; if (mv.turn === 'L') L++; else if (mv.turn === 'R') R++; else Tn++; }
    const share = (x: number) => x / Math.max(1, L + R + Tn);
    const pL = share(L) * 0.5, pR = share(R) * 0.5; // movement-count proxy, halved (most traffic goes straight)
    // opposing flow for permissive lefts
    const opp = n.arms.find((a) => a !== arm && Math.abs(Math.abs(a.angle - arm.angle) - Math.PI) < 0.8);
    let vo = 0;
    if (opp) { const ol = opp.inLanes.find((l) => l.kind === 'general'); if (ol) { const os = sim.dl.get(sim.laneDl.get(ol)!)!; vo = (os.veh - os.bike) / h; } }
    const fLT = 1 / (1 + pL * (0.5 + vo / 600));
    const fRT = 1 - 0.15 * pR;
    const pedFlow = arm.crosswalk ? (sim.edge.get(arm.crosswalk)?.passes ?? 0) / h : 0;
    const fpb = 1 - Math.min(0.5, (pL + pR) * Math.min(1, pedFlow / 1500));
    const s = 1900 * N * fw * fhv * fp * fbb * fLT * fRT * fpb;
    const ph = sig.phases.find((p) => p.arms.includes(arm));
    const g = ph ? ph.green : 0, C = sig.cycle;
    const c = (s * g) / C;
    const X = c > 0 ? v / c : 9;
    const T = 0.25, k = 0.5, I = 1;
    const d1 = (0.5 * C * (1 - g / C) ** 2) / (1 - Math.min(1, X) * (g / C));
    const d2 = c > 0 ? 900 * T * ((X - 1) + Math.sqrt((X - 1) ** 2 + (8 * k * I * X) / (c * T))) : 300;
    const d = d1 + d2;
    out.push({ arm, name: arm.link.name, lanes: N, width: W, v, s, g, C, c, X, d, los: losSignal(d), factors: { fw, fhv, fp, fbb, fLT, fRT, fpb } });
  }
  return out;
}

export interface MinorHCM { arm: Arm; name: string; v: number; vc: number; c: number; X: number; d: number; los: LOS }

/** Two-way stop/yield control: minor-street approach capacity (HCM gap acceptance). */
export function unsignalHCM(sim: Sim, n: MNode): MinorHCM[] {
  if (n.signal || n.gate) return [];
  const h = sim.hours();
  const arms = n.arms.filter((a) => a.inLanes.some((l) => l.kind === 'general'));
  if (arms.length < 2) return [];
  const maxRank = Math.max(...arms.map((a) => a.link.rank));
  const flow = (a: Arm) => { const l = a.inLanes.find((x) => x.kind === 'general')!; const s = sim.dl.get(sim.laneDl.get(l)!)!; return (s.veh - s.bike) / h; };
  const major = arms.filter((a) => a.link.rank === maxRank);
  const minor = arms.filter((a) => a.link.rank < maxRank);
  const vcMajor = major.reduce((s, a) => s + flow(a), 0);
  return minor.map((arm) => {
    const v = flow(arm), vc = Math.max(1, vcMajor);
    const tc = 6.5, tf = 3.4;
    const c = (vc * Math.exp((-vc * tc) / 3600)) / (1 - Math.exp((-vc * tf) / 3600));
    const X = v / c, T = 0.25;
    const d = 3600 / c + 900 * T * ((X - 1) + Math.sqrt((X - 1) ** 2 + ((3600 / c) * X) / (450 * T))) + 5;
    return { arm, name: arm.link.name, v, vc, c, X, d, los: losUnsignal(d) };
  });
}
