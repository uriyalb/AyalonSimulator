// Deterministic traffic model for the simplified block:
// fixed peak-hour OD matrix between the gates, user-equilibrium assignment by the method of successive
// averages (MSA), BPR link times, HCM/Webster signalised delay at the 4 corners, HCM two-way-stop delay
// where Hissin / Lev Avraham meet the main streets, and a single demand elasticity.
import type { Block, Seg, StreetId, StreetSet } from './block';
import { sidewalk, isInner, isArm, isStreet, segRank, segName, innerStrips, laneWidth, widthFactor, busBesideParking, type LrtCfg } from './block';
import { losSignal, losUnsignal, losFlow, type LOS } from '../analytic/hcm';

export interface LaneSpec { fwd: number; back: number; busFwd: boolean; busBack: boolean; parking: number }
export interface Arc { id: string; seg: Seg; dir: 'fwd' | 'back'; from: string; to: string; lanes: number; bus: boolean; parking: boolean; t0: number; group: string }

export interface Net { arcs: Arc[]; out: Map<string, Arc[]>; byNode: Map<string, Arc[]>; gates: Set<string> }

/** Lane spec of a segment: street settings, with optional per-segment overrides (Hissin pieces, Lev Avraham). */
export type SpecFn = (seg: Seg) => LaneSpec | null;

export function specFromSettings(set: Record<StreetId, StreetSet>, over: Record<string, LaneSpec | null> = {}): SpecFn {
  return (seg) => {
    if (seg.id in over) return over[seg.id];
    if (isInner(seg)) {
      const d = seg.inner!.dir;
      if (d === 'none') return null;
      const n = innerStrips(seg.inner!.row, seg.inner!.minWalk ?? 1.8, d).filter((x) => x.kind === 'parking').length;
      return { fwd: d === 'back' ? 0 : 1, back: d === 'fwd' ? 0 : 1, busFwd: false, busBack: false, parking: n };
    }
    if (seg.street === 'arm') {
      const d = seg.arm!.dir;
      return { fwd: d === 'in' ? 0 : 1, back: d === 'out' ? 0 : 1, busFwd: true, busBack: true, parking: 0 };
    }
    const s = set[seg.street as StreetId];
    return { fwd: s.fwd, back: s.back, busFwd: s.busFwd, busBack: s.busBack, parking: s.parking };
  };
}

/** Directed arcs of the network. Extra arcs (garage access) end or start at extra gates. */
export function buildNet(B: Block, spec: SpecFn, extra: Arc[] = [], extraGates?: string[]): Net {
  const arcs: Arc[] = [];
  const gates = new Set(B.gates);
  for (const seg of B.segs) {
    const sp = spec(seg);
    if (!sp) continue;
    const speed = isArm(seg) || isInner(seg) ? 30 : B.cfg.streets[seg.street].speed;
    const t0 = seg.len / (speed / 3.6);
    const group = isArm(seg) ? seg.arm!.id : isInner(seg) ? seg.inner!.id : seg.street;
    if (sp.fwd > 0 || sp.busFwd) arcs.push({ id: `${seg.id}+`, seg, dir: 'fwd', from: seg.a, to: seg.b, lanes: sp.fwd, bus: sp.busFwd, parking: sp.parking > 0, t0, group });
    if (sp.back > 0 || sp.busBack) arcs.push({ id: `${seg.id}-`, seg, dir: 'back', from: seg.b, to: seg.a, lanes: sp.back, bus: sp.busBack, parking: sp.parking > 0, t0, group });
  }
  for (const a of extra) {
    arcs.push(a);
    if (!extraGates) { if (!B.nodes.has(a.to)) gates.add(a.to); if (!B.nodes.has(a.from)) gates.add(a.from); }
  }
  for (const g of extraGates ?? []) gates.add(g);
  const out = new Map<string, Arc[]>(), byNode = new Map<string, Arc[]>();
  for (const a of arcs) {
    if (!out.has(a.from)) out.set(a.from, []);
    out.get(a.from)!.push(a);
    if (!byNode.has(a.to)) byNode.set(a.to, []);
    byNode.get(a.to)!.push(a);
  }
  return { arcs, out, byNode, gates };
}

// ---------------- demand ----------------
export interface OD { o: string; d: string; v: number }
const reachCache = new WeakMap<Block, Set<string>>();
/** Origin->destination pairs that have a legal route in today's network (the rest of the demand uses other streets). */
function reachableToday(B: Block): Set<string> {
  let r = reachCache.get(B);
  if (!r) {
    r = new Set();
    const net = buildNet(B, specFromSettings(B.today));
    const cost = new Map(net.arcs.map((a) => [a, a.t0]));
    for (const a of B.cfg.arms) { const p = shortest(net, B, a.to, cost); for (const d of p.cost.keys()) r.add(a.to + '>' + d); }
    reachCache.set(B, r);
  }
  return r;
}
/** Origin>destination pairs reachable in a given network (used for the garage's extra trips). */
function reachFrom(net: Net, B: Block): Set<string> {
  const r = new Set<string>(), cost = new Map(net.arcs.map((a) => [a, a.t0]));
  for (const g of net.gates) for (const d of shortest(net, B, g, cost).cost.keys()) r.add(g + '>' + d);
  return r;
}
export function odMatrix(B: Block): OD[] {
  const cfg = B.cfg, ok = reachableToday(B);
  const armAt = new Map(cfg.arms.map((a) => [a.to, a]));
  const origins = cfg.arms.filter((a) => a.dir !== 'out' && (cfg.gateCars[a.to] ?? 0) > 0);
  const dests = cfg.arms.filter((a) => a.dir !== 'in');
  const od: OD[] = [];
  for (const o of origins) {
    const po = B.nodes.get(o.to)!;
    const w = dests.filter((d) => d.to !== o.to && ok.has(o.to + '>' + d.to)).map((d) => {
      const pd = B.nodes.get(d.to)!;
      const dist = Math.hypot(pd[0] - po[0], pd[1] - po[1]);
      const same = armAt.get(d.to)!.name === o.name ? 4 : 1;
      return { d: d.to, w: same * Math.exp(-dist / 400) };
    });
    const tot = w.reduce((s, x) => s + x.w, 0);
    if (tot > 0) for (const x of w) od.push({ o: o.to, d: x.d, v: (cfg.gateCars[o.to] * x.w) / tot });
  }
  return od;
}

// ---------------- junction delay ----------------
export interface Approach { arc: Arc; v: number; c: number; x: number; d: number; g: number; los: LOS; signal: boolean; start?: number }

function hcmDelay(C: number, lam: number, c: number, x: number): number {
  const T = 0.25;
  const d1 = (0.5 * C * (1 - lam) ** 2) / (1 - Math.min(1, x) * lam);
  const d2 = c > 0 ? 900 * T * ((x - 1) + Math.sqrt((x - 1) ** 2 + (4 * x) / (c * T))) : 300;
  return Math.min(900, d1 + d2);
}

export function junctionDelays(B: Block, net: Net, flow: Map<Arc, number>, busUse: Map<Arc, boolean>, wf: (a: Arc) => number = () => 1): Map<Arc, Approach> {
  const A = B.cfg.assumptions, res = new Map<Arc, Approach>();
  // saturation flow: parking manoeuvres, buses stopping in a mixed lane, and turning traffic yielding to
  // the heavy pedestrian streams of central Tel Aviv (HCM f_p, f_bb, f_LT/f_RT/f_pb lumped)
  const sat = (a: Arc) => A.satFlow * (a.parking ? 0.92 : 1) * (busUse.get(a) && !a.bus ? 0.93 : 1) * 0.85 * wf(a);
  for (const [node, ins] of net.byNode) {
    const corner = B.cfg.corners[node];
    const cars = ins.filter((a) => a.lanes > 0);
    if (corner) {
      const C = A.cycle, L = 10;
      const phaseOf = (a: Arc) => corner.phases.findIndex((p) => p.includes(a.group));
      const y = corner.phases.map((_, i) => Math.max(0.05, ...cars.filter((a) => phaseOf(a) === i).map((a) => (flow.get(a) ?? 0) / (sat(a) * a.lanes))));
      const Y = y.reduce((s, x) => s + x, 0);
      const g = y.map((yi) => Math.max(12, ((C - L) * yi) / Y));
      const gs = g.reduce((s, x) => s + x, 0);
      const gg = g.map((x) => (x * (C - L)) / gs);
      const starts: number[] = [];
      gg.reduce((t, x, i) => { starts[i] = t; return t + x + L / gg.length; }, 0);
      for (const a of ins) {
        const i = Math.max(0, phaseOf(a));
        const lam = gg[i] / C;
        const v = flow.get(a) ?? 0;
        const c = a.lanes > 0 ? sat(a) * a.lanes * lam : 0;
        const x = c > 0 ? v / c : 0;
        const d = a.lanes > 0 ? hcmDelay(C, lam, c, x) : 0.5 * C * (1 - lam) ** 2 / 1; // bus-only approach: uniform delay
        res.set(a, { arc: a, v, c, x, d, g: gg[i], los: losSignal(d), signal: true, start: starts[i] });
      }
    } else {
      // two-way stop: the lower-rank street yields to the higher-rank one
      const rank = (a: Arc) => segRank(B, a.seg);
      const maxR = Math.max(0, ...ins.map(rank));
      const vc = ins.filter((a) => rank(a) === maxR).reduce((s, a) => s + (flow.get(a) ?? 0), 0);
      for (const a of ins) {
        const v = flow.get(a) ?? 0;
        if (rank(a) === maxR || vc < 1) { res.set(a, { arc: a, v, c: 1800 * Math.max(1, a.lanes), x: v / 1800, d: 0, g: 0, los: 'A', signal: false }); continue; }
        const c = (vc * Math.exp((-vc * 6.5) / 3600)) / (1 - Math.exp((-vc * 3.4) / 3600));
        const x = v / c, T = 0.25;
        const d = Math.min(900, 3600 / c + 900 * T * ((x - 1) + Math.sqrt((x - 1) ** 2 + ((3600 / c) * x) / (450 * T))) + 5);
        res.set(a, { arc: a, v, c, x, d, g: 0, los: losUnsignal(d), signal: false });
      }
    }
  }
  return res;
}

// ---------------- assignment ----------------
interface Paths { cost: Map<string, number>; path: Map<string, Arc[]> }

function shortest(net: Net, B: Block, o: string, cost: Map<Arc, number>): Paths {
  const dist = new Map<Arc, number>(), prev = new Map<Arc, Arc>(), done = new Set<Arc>();
  const q: Arc[] = [];
  for (const a of net.out.get(o) ?? []) if (a.lanes > 0) { dist.set(a, cost.get(a)!); q.push(a); }
  const res: Paths = { cost: new Map(), path: new Map() };
  while (q.length) {
    let bi = 0;
    for (let i = 1; i < q.length; i++) if (dist.get(q[i])! < dist.get(q[bi])!) bi = i;
    const a = q.splice(bi, 1)[0];
    if (done.has(a)) continue;
    done.add(a);
    if (net.gates.has(a.to)) {
      if (!res.cost.has(a.to)) {
        const p = [a];
        let x = a;
        while (prev.has(x)) { x = prev.get(x)!; p.unshift(x); }
        res.cost.set(a.to, dist.get(a)!); res.path.set(a.to, p);
      }
      continue;
    }
    for (const n of net.out.get(a.to) ?? []) {
      if (n.lanes <= 0 || n.seg === a.seg || (n.seg.parent && n.seg.parent === a.seg.parent)) continue; // no U-turns (nor back up a ramp)
      const dd = dist.get(a)! + cost.get(n)!;
      if (!dist.has(n) || dd < dist.get(n)!) { dist.set(n, dd); prev.set(n, a); q.push(n); }
    }
  }
  return res;
}

/** Capacity vs actual use, people per hour, at one screenline across the street. */
export interface CapAct { cap: number; act: number }
export interface StreetFlows {
  dir: Record<'fwd' | 'back', { car: CapAct; bus: CapAct; bike: CapAct; lrt: CapAct; lanes: number; busLane: boolean }>;
  walk: { cap: number; act: number; width: number; los: LOS; over: boolean };
  cap: number; act: number; road: CapAct;
  cars: number; buses: number; busRiders: number; bikes: number; peds: number; people: number; maxX: number;
}
// people per hour a strip can move (comparable to NACTO's 'people per lane' figures): a bus lane at
// 80 buses/h x 60, a bike lane at 2,000 per direction, a sidewalk at HCM's LOS C flow (33 ped/min/m)
export const CAP = { busLane: 80 * 60, bikeLane: 2000, walkPerMetreMin: 33 };
/** people one bus can carry (seated and standing, comfortable) */
const BUS_SEATS = 60;

export interface Result {
  flow: Map<Arc, number>; appr: Map<Arc, Approach>; speed: Map<Arc, number>; net: Net;
  served: number; unserved: number; vehHoursDelay: number; meanDelay: number;
  odCost: Map<string, number>;
  streets: Record<StreetId, StreetFlows>;
  routes: { o: string; d: string; v: number; arcs: Arc[] }[];
  buses: { name: string; ok: boolean; time: number; riders: number; perHour: number }[];
  corners: { node: string; name: string; delay: number; los: LOS; maxX: number }[];
  totalPeople: number;
  /** light rail per street that has it on */
  lrt: Record<StreetId, LrtFlows>;
}
export interface LrtFlows { name: string; headway: number; perHour: number; cap: number; riders: { fwd: number; back: number }; on: number; off: number; crowded: boolean }

/** Riders respond to the wait (half the headway): load x (h / h0)^-e, up to what the trains can carry. */
export function lrtFlows(L: LrtCfg, headway: number): LrtFlows {
  const k = Math.pow(headway / L.headway, -L.elasticity), perHour = 60 / headway, cap = perHour * L.vehCap;
  const want = { fwd: L.load.fwd * k, back: L.load.back * k };
  const riders = { fwd: Math.min(cap, want.fwd), back: Math.min(cap, want.back) };
  const served = (riders.fwd + riders.back) / Math.max(1, want.fwd + want.back);
  return { name: L.name, headway, perHour, cap, riders, on: L.onOff.on * k * served, off: L.onOff.off * k * served, crowded: want.fwd > cap || want.back > cap };
}

export interface AssignOpts { carScale?: number; base?: Result; extraArcs?: Arc[]; extraOD?: OD[]; extraGates?: string[] }
export function assign(B: Block, set: Record<StreetId, StreetSet>, spec: SpecFn, opts: AssignOpts = {}): Result {
  const net = buildNet(B, spec, opts.extraArcs, opts.extraGates);
  const reach = opts.extraOD?.length ? reachFrom(net, B) : null;
  const od0 = [...odMatrix(B).map((x) => ({ ...x, v: x.v * (opts.carScale ?? 1) })), ...(opts.extraOD ?? []).filter((x) => reach!.has(x.o + '>' + x.d))];
  // lane-width factor of a decision street's lanes (1 for 3.2 m lanes)
  const wf = (a: Arc) => (isStreet(a.seg) && set[a.seg.street] ? widthFactor(laneWidth(B.cfg.streets[a.seg.street], set[a.seg.street], a.dir)) : 1);
  const busUse = new Map<Arc, boolean>();
  const lines = B.cfg.busLines.map((ln) => {
    const arcs: Arc[] = [];
    let ok = true;
    for (let i = 1; i < ln.path.length; i++) {
      const a = net.arcs.find((x) => x.from === ln.path[i - 1] && x.to === ln.path[i] && (x.bus || x.lanes > 0));
      if (!a) { ok = false; break; }
      arcs.push(a);
      busUse.set(a, true);
    }
    return { ln, arcs, ok };
  });
  const run = (od: OD[]) => {
    let flow = new Map<Arc, number>();
    let appr = junctionDelays(B, net, flow, busUse, wf);
    let paths = new Map<string, Paths>();
    const costOf = (f: Map<Arc, number>, ap: Map<Arc, Approach>) => {
      const c = new Map<Arc, number>();
      for (const a of net.arcs) {
        const v = f.get(a) ?? 0, cap = Math.max(1, a.lanes) * 1800 * wf(a);
        c.set(a, a.t0 * (1 + 0.15 * (v / cap) ** 4) + (ap.get(a)?.d ?? 0));
      }
      return c;
    };
    for (let k = 1; k <= 40; k++) {
      const cost = costOf(flow, appr);
      const aon = new Map<Arc, number>();
      paths = new Map();
      for (const o of new Set(od.map((x) => x.o))) paths.set(o, shortest(net, B, o, cost));
      for (const x of od) {
        const p = paths.get(x.o)!.path.get(x.d);
        if (p) for (const a of p) aon.set(a, (aon.get(a) ?? 0) + x.v);
      }
      const nf = new Map<Arc, number>();
      for (const a of net.arcs) nf.set(a, (flow.get(a) ?? 0) * (1 - 1 / k) + (aon.get(a) ?? 0) / k);
      flow = nf;
      appr = junctionDelays(B, net, flow, busUse, wf);
    }
    const cost = costOf(flow, appr);
    const odCost = new Map<string, number>();
    const routes: Result['routes'] = [];
    for (const o of new Set(od.map((x) => x.o))) {
      const p = shortest(net, B, o, cost);
      for (const [d, c] of p.cost) odCost.set(o + '>' + d, c);
      for (const x of od) if (x.o === o && p.path.has(x.d) && x.v > 0) routes.push({ o, d: x.d, v: x.v, arcs: p.path.get(x.d)! });
    }
    return { flow, appr, odCost, routes };
  };
  let od = od0;
  let r = run(od);
  if (opts.base) {
    // demand elasticity: trips whose cost rose drop off (other mode / time / route outside the map), and vice versa
    const e = B.cfg.assumptions.elasticity;
    od = od0.map((x) => {
      const c = r.odCost.get(x.o + '>' + x.d), c0 = opts.base!.odCost.get(x.o + '>' + x.d);
      if (c === undefined) return { ...x, v: 0 };
      if (c0 === undefined) return x;
      return { ...x, v: x.v * Math.max(0.3, Math.min(1.5, (c / c0) ** -e)) };
    });
    r = run(od);
  }
  const { flow, appr, odCost, routes } = r;
  const served = od.reduce((s, x) => s + (odCost.has(x.o + '>' + x.d) ? x.v : 0), 0);
  // trips with no legal route inside the map (they must go around the block)
  const unserved = od0.reduce((s, x) => s + (odCost.has(x.o + '>' + x.d) ? 0 : x.v), 0);
  let vh = 0;
  for (const [a, ap] of appr) vh += (flow.get(a) ?? 0) * ap.d / 3600;
  const speed = new Map<Arc, number>();
  for (const a of net.arcs) {
    const v = flow.get(a) ?? 0, cap = Math.max(1, a.lanes) * 1800;
    speed.set(a, a.seg.len / (a.t0 * (1 + 0.15 * (v / cap) ** 4)));
  }
  // buses
  const A = B.cfg.assumptions;
  const buses = lines.map(({ ln, arcs, ok }) => {
    if (!ok) return { name: ln.name, ok, time: 0, riders: 0, perHour: ln.perHour };
    let t = 0;
    for (const a of arcs) {
      const slow = a.bus && isStreet(a.seg) && busBesideParking(B.cfg.streets[a.seg.street], set[a.seg.street], a.dir) ? 0.93 : 1;
      const sp = a.bus ? 6 * slow : Math.min(6, (speed.get(a) ?? 6) * 0.85);
      t += a.seg.len / sp + (isArm(a.seg) ? 0 : 20 * Math.max(0.5, a.seg.len / 300));
      const ap = appr.get(a);
      if (ap) t += a.bus ? (ap.signal ? 0.5 * A.cycle * (1 - ap.g / A.cycle) ** 2 : 0) : ap.d;
    }
    const base = opts.base?.buses.find((b) => b.name === ln.name);
    const riders = ln.perHour * A.busOcc * (base && base.time > 0 ? Math.max(0.5, Math.min(1.5, (t / base.time) ** -0.4)) : 1);
    return { name: ln.name, ok, time: t, riders, perHour: ln.perHour };
  });
  // light rail: riders, and the people getting on and off at the station walk on the sidewalks around it
  const lrt = {} as Result['lrt'];
  const extraPeds: Record<StreetId, number> = {};
  for (const st of B.streets) {
    const L = B.cfg.streets[st].lrt;
    if (!L || !set[st].lrt) continue;
    const f = lrtFlows(L, set[st].lrtHeadway ?? L.headway);
    lrt[st] = f;
    const walkers = f.on + f.off, cross = L.station.cross;
    extraPeds[st] = (extraPeds[st] ?? 0) + walkers * (cross ? 0.6 : 1);
    if (cross) extraPeds[cross] = (extraPeds[cross] ?? 0) + walkers * 0.4;
  }
  // per street: capacity vs actual, per direction, at the street's busiest point
  const streets = {} as Result['streets'];
  for (const st of B.streets) {
    const segs = B.bySt[st];
    const s = set[st], c = B.cfg.streets[st];
    const arcsOf = (d: 'fwd' | 'back') => net.arcs.filter((a) => segs.includes(a.seg) && a.dir === d);
    let maxX = 0;
    for (const a of net.arcs.filter((x) => segs.includes(x.seg))) maxX = Math.max(maxX, appr.get(a)?.x ?? 0);
    const anyLane = s.fwd + s.back > 0;
    const bikesTot = (s.bike ? B.cfg.bikes.withLane : anyLane ? B.cfg.bikes.withoutLane : B.cfg.bikes.withoutLane * 1.5) * (c.rank === 1 ? 0.4 : 1);
    const dir = {} as StreetFlows['dir'];
    for (const d of ['fwd', 'back'] as const) {
      const arcs = arcsOf(d).filter((a) => a.lanes > 0);
      const lanes = d === 'fwd' ? s.fwd : s.back, busLane = d === 'fwd' ? s.busFwd : s.busBack;
      // car capacity: the bottleneck of this direction (a signal's green share, or the lanes themselves)
      let capV = lanes > 0 ? lanes * A.satFlow * 0.85 * widthFactor(laneWidth(c, s, d)) : 0;
      for (const a of arcs) { const ap = appr.get(a); if (ap?.signal && ap.c > 0) capV = Math.min(capV, ap.c); }
      const actV = Math.max(0, ...arcs.map((a) => flow.get(a) ?? 0));
      const here = lines.filter((l) => l.ok && l.arcs.some((a) => segs.includes(a.seg) && a.dir === d));
      const lineRiders = here.reduce((t, l) => t + buses.find((b) => b.name === l.ln.name)!.riders, 0);
      // buses in a general lane take road space (2 car equivalents each) and bring their seats
      const busesMixed = busLane ? 0 : here.reduce((t, l) => t + l.ln.perHour, 0);
      const carCapV = Math.max(0, capV - 2 * busesMixed);
      dir[d] = {
        car: { cap: carCapV * A.carOcc, act: actV * A.carOcc },
        bus: { cap: busLane ? CAP.busLane : busesMixed * BUS_SEATS, act: lineRiders },
        bike: { cap: s.bike ? CAP.bikeLane : 0, act: bikesTot / 2 },
        lrt: lrt[st] ? { cap: lrt[st].cap, act: lrt[st].riders[d] } : { cap: 0, act: 0 },
        lanes, busLane,
      };
    }
    const walkW = sidewalk(c, s);
    const eff = Math.max(0.6, walkW - 0.8);
    const peds = B.cfg.peds[st] + (extraPeds[st] ?? 0);
    const walkCap = 2 * eff * CAP.walkPerMetreMin * 60;
    const walk = { cap: walkCap, act: Math.min(peds, walkCap), width: walkW, los: losFlow(peds / 2 / 60 / eff), over: peds > walkCap };
    const cap = dir.fwd.car.cap + dir.back.car.cap + dir.fwd.bus.cap + dir.back.bus.cap + dir.fwd.bike.cap + dir.back.bike.cap + dir.fwd.lrt.cap + dir.back.lrt.cap + walk.cap;
    const act = dir.fwd.car.act + dir.back.car.act + dir.fwd.bus.act + dir.back.bus.act + dir.fwd.bike.act + dir.back.bike.act + dir.fwd.lrt.act + dir.back.lrt.act + walk.act;
    const cars = (dir.fwd.car.act + dir.back.car.act) / A.carOcc;
    const busRiders = dir.fwd.bus.act + dir.back.bus.act;
    const busesH = lines.filter((l) => l.ok && l.arcs.some((a) => segs.includes(a.seg))).reduce((t, l) => t + l.ln.perHour, 0);
    const road = { cap: cap - walk.cap, act: act - walk.act };
    streets[st] = { dir, walk, cap, act, road, cars, buses: busesH, busRiders, bikes: bikesTot, peds, people: act, maxX };
  }
  const corners = Object.keys(B.cfg.corners).map((node) => {
    const ins = (net.byNode.get(node) ?? []).filter((a) => a.lanes > 0);
    const vs = ins.reduce((s, a) => s + (flow.get(a) ?? 0), 0);
    const d = vs ? ins.reduce((s, a) => s + (flow.get(a) ?? 0) * (appr.get(a)?.d ?? 0), 0) / vs : 0;
    const name = [...new Set(ins.map((a) => segName(B, a.seg)))].slice(0, 2).join(' / ');
    return { node, name, delay: d, los: losSignal(d), maxX: Math.max(0, ...ins.map((a) => appr.get(a)?.x ?? 0)) };
  });
  const totalCars = served;
  const meanDelay = totalCars ? (vh * 3600) / totalCars : 0;
  const totalPeople = B.streets.reduce((s, st) => s + streets[st].people, 0);
  return { flow, appr, speed, net, served, unserved, vehHoursDelay: vh, meanDelay, odCost, streets, buses, corners, totalPeople, routes, lrt };
}
