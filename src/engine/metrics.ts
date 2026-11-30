// Summaries of a running simulation, shared by the UI and the headless sweep.
import type { Sim } from './sim';
import type { MLink, MNode, PedEdge, DLink } from './network';
import { losSignal, losUnsignal, losFlow, losSpace, signalHCM, unsignalHCM, type LOS } from '../analytic/hcm';

export interface StreetRow { name: string; cars: number; buses: number; bikes: number; peds: number; persons: number; speed: number }
export interface NodeRow { node: MNode; name: string; delay: number; n: number; los: LOS; signal: boolean; hcmDelay?: number; hcmLos?: LOS; hcmX?: number }
export interface WalkRow { edge: PedEdge; name: string; side: string; eff: number; perHour: number; unitFlow: number; space: number; los: LOS; losFlow: LOS }

export interface Summary {
  minutes: number;
  personsPerHour: number;   // people who passed through the area (all modes), per hour
  byMode: { car: number; bus: number; bike: number; walk: number };
  vehDelay: number;         // mean delay per completed car trip, s (incl. waiting outside the map)
  outside: number;          // cars queued outside the map now
  worstNode?: NodeRow;
  worstWalk?: WalkRow;
  crossWait: number;        // mean wait at crossings, s
  personHoursLost: number;  // person-hours of delay per hour (cars + bus riders)
  streets: StreetRow[];
  nodes: NodeRow[];
  walks: WalkRow[];
}

export function summarize(sim: Sim): Summary {
  const h = sim.hours();
  const m = sim.m;
  // people through the area: count persons entering each gate-sourced dlink + ped and bike trips
  let car = 0, bus = 0, bike = 0;
  for (const [d, st] of sim.dl) {
    if (!d.from.gate) continue;
    bus += (st.bus * sim.d.busOccupancy);
    bike += st.bike;
    car += (st.veh - st.bus - st.bike - st.delivery) * sim.d.carOccupancy + st.delivery;
  }
  const walk = sim.trips.peds;
  const byMode = { car: car / h, bus: bus / h, bike: bike / h, walk: walk / h };
  const personsPerHour = byMode.car + byMode.bus + byMode.bike + byMode.walk;

  // nodes
  const nodes: NodeRow[] = [];
  const hcmSig = new Map<MNode, ReturnType<typeof signalHCM>>();
  for (const n of m.nodes) {
    if (n.gate) continue;
    const st = sim.node.get(n)!;
    if (!st.n) continue;
    const delay = st.delay / st.n;
    const row: NodeRow = { node: n, name: nodeName(n), delay, n: st.n / h, los: n.signal ? losSignal(delay) : losUnsignal(delay), signal: !!n.signal };
    if (n.signal) {
      const a = signalHCM(sim, n);
      hcmSig.set(n, a);
      const vsum = a.reduce((s, x) => s + x.v, 0);
      if (vsum > 0) { row.hcmDelay = a.reduce((s, x) => s + x.d * x.v, 0) / vsum; row.hcmLos = losSignal(row.hcmDelay); row.hcmX = Math.max(...a.map((x) => x.X)); }
    } else {
      const a = unsignalHCM(sim, n);
      if (a.length) { const w = a.reduce((s, x) => (x.d > s.d ? x : s)); row.hcmDelay = w.d; row.hcmLos = w.los; row.hcmX = w.X; }
    }
    nodes.push(row);
  }
  nodes.sort((a, b) => b.delay - a.delay);

  // walkways
  const walks: WalkRow[] = [];
  for (const e of m.pedEdges) {
    if (e.kind !== 'sidewalk' && e.kind !== 'plaza') continue;
    const st = sim.edge.get(e)!;
    const perHour = st.passes / h;
    const unitFlow = perHour / 60 / Math.max(0.6, e.eff);
    const avgPeds = st.pedSec / Math.max(1, sim.t - sim.statT0);
    const space = avgPeds > 0 ? e.area / avgPeds : 99;
    walks.push({ edge: e, name: e.link!.name, side: e.side ?? '', eff: e.eff, perHour, unitFlow, space, los: losSpace(space), losFlow: losFlow(unitFlow) });
  }
  walks.sort((a, b) => b.unitFlow - a.unitFlow);

  // streets
  const streets = streetRows(sim);
  let cw = 0, cwn = 0;
  for (const st of sim.cw.values()) { cw += st.wait; cwn += st.n; }
  const vehDelay = sim.trips.veh ? sim.trips.delay / sim.trips.veh : 0;
  let busRiders = 0;
  for (const [, st] of sim.dl) busRiders += 0 * st.bus;
  const personHoursLost = (sim.trips.delay * sim.d.carOccupancy) / 3600 / h + busRiders;
  return {
    minutes: (sim.t - sim.statT0) / 60, personsPerHour, byMode, vehDelay, outside: sim.outside(),
    worstNode: nodes[0], worstWalk: walks[0], crossWait: cwn ? cw / cwn : 0, personHoursLost, streets, nodes, walks,
  };
}

export function nodeName(n: MNode): string {
  if (n.name) return n.name.replace(/\s+/g, ' ').trim();
  const names = [...new Set(n.arms.map((a) => a.link.name))];
  return names.join(' / ');
}

/** Persons per hour per street: for each street, the busiest of its links (both directions + both sidewalks). */
export function streetRows(sim: Sim): StreetRow[] {
  const h = sim.hours();
  const byLink = new Map<MLink, StreetRow>();
  for (const l of sim.m.links) byLink.set(l, { name: l.name, cars: 0, buses: 0, bikes: 0, peds: 0, persons: 0, speed: 0 });
  const sp = new Map<MLink, { t: number; f: number }>();
  for (const [d, st] of sim.dl) {
    const r = byLink.get(d.link)!;
    r.cars += (st.veh - st.bus - st.bike) / h; r.buses += st.bus / h; r.bikes += st.bike / h;
    const x = sp.get(d.link) ?? { t: 0, f: 0 };
    if (st.n) { x.t += st.tSum; x.f += (d.ttFree * st.n); }
    sp.set(d.link, x);
  }
  for (const [e, st] of sim.edge) if (e.link && (e.kind === 'sidewalk' || e.kind === 'plaza')) byLink.get(e.link)!.peds += st.passes / h;
  for (const [l, r] of byLink) {
    r.persons = r.cars * sim.d.carOccupancy + r.buses * sim.d.busOccupancy + r.bikes + r.peds;
    const x = sp.get(l);
    r.speed = x && x.t > 0 ? x.f / x.t : 1;
  }
  // per street, the busiest link for each mode (a screenline across the street at its busiest point)
  const byName = new Map<string, StreetRow>();
  for (const r of byLink.values()) {
    const cur = byName.get(r.name);
    if (!cur) { byName.set(r.name, { ...r }); continue; }
    cur.cars = Math.max(cur.cars, r.cars); cur.buses = Math.max(cur.buses, r.buses); cur.bikes = Math.max(cur.bikes, r.bikes);
    cur.peds = Math.max(cur.peds, r.peds); cur.persons = Math.max(cur.persons, r.persons); cur.speed = Math.min(cur.speed, r.speed);
  }
  return [...byName.values()].filter((r) => r.persons > 0).sort((a, b) => b.persons - a.persons);
}

/** Congestion index per directed link for the heat map: 0 free flow .. 1 jammed. */
export function congestion(sim: Sim, d: DLink): number {
  let q = 0, n = 0;
  for (const l of d.motor) { const st = sim.lane.get(l)!; if (st.samples) { q += st.qSum / st.samples / Math.max(10, l.poly.len); n++; } }
  return n ? Math.min(1, q / n) : 0;
}
