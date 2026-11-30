import type { Pt } from './geom';

// ---------- input: generated network.json ----------
export interface RawNode { id: string; p: Pt; gate: boolean }
export interface RawLink {
  id: string; a: string; b: string; name: string; code: number; type: string; kivun: number;
  pts: Pt[]; length: number; rowWidth: number;
  frontage: { left: number; right: number };
  trees: { left: number; right: number };
  businesses: { left: number; right: number };
  addresses: number;
  bike?: { width?: number; direction?: string; level?: string; name?: string };
  busLane?: Record<string, unknown>[];
}
export interface RawNetwork {
  id: string; name: string; origin: [number, number];
  view: [number, number, number, number];
  netPoly: Pt[]; boundary: Pt[];
  nodes: RawNode[]; links: RawLink[];
  signals: { node: string; name: string; controller: number }[];
  busStops: { name: string; stopId: number; link: string; along: number; side: number; p: Pt }[];
  background: { buildings: number[][]; green: number[][]; streets: { name: string; type: string; pts: number[] }[] };
}

// ---------- cross-section ----------
export type StripType = 'sidewalk' | 'lane' | 'busLane' | 'bikeLane' | 'parking' | 'loading' | 'median' | 'planting' | 'plaza';
/** Direction of a traffic strip relative to the link's a->b digitisation. */
export type Dir = 'ab' | 'ba' | 'both';
export interface Strip { type: StripType; width: number; dir?: Dir }

/** Strip template: dir is 'fwd' | 'back' | 'both' relative to the street's reference direction. */
export interface TemplateStrip { type: StripType; width: number; dir?: 'fwd' | 'back' | 'both' }

export interface StreetConfig {
  rank: number;                 // 3 arterial, 2 collector, 1 local
  speed: number;                // posted / desired speed km/h
  /** Reference compass bearing for 'fwd' (two-way templates). One-way templates use the legal direction from k_kivun. */
  refBearing?: number;
  template: TemplateStrip[];
  cafe?: number;                // metres of sidewalk taken by café seating where businesses front the street
  verify?: string;              // note for the field-check list
}

export interface SignalPlan {
  cycle: number;
  offset?: number;
  /** phases: list of incoming arm link ids served together, with green seconds */
  phases: { arms: string[]; green: number }[];
}

export interface Poi { name: string; lonlat: [number, number]; peds: number }
export interface BusRoute { name: string; from: string; to: string; headway: number }

export interface DemandParams {
  hour: number;          // time of day 0..23
  carScale: number;      // multipliers on peak defaults
  pedScale: number;
  bikeScale: number;
  busOccupancy: number;  // persons per bus
  carOccupancy: number;
  sidewalkCycling: number; // share of cyclists riding on sidewalk where no bike lane
  deliveriesPerHour: number; // delivery stops per 100 businesses per hour
  cafe: number;          // multiplier on café seating encroachment (0..2)
}

export interface BlockConfig {
  id: string; title: string; subtitle: string;
  exclude: string[];
  streets: Record<string, StreetConfig>;
  /** per-link overrides of strips (a->b orientation) or legal direction */
  linkOverrides?: Record<string, { strips?: Strip[]; oneway?: 'ab' | 'ba' | 'two' | 'none' }>;
  bans: string[];                 // "linkIn>node>linkOut"
  signals: Record<string, SignalPlan | 'auto'>;
  gateVeh: Record<string, number>; // veh/h entering at gate node (peak); missing -> by rank
  gatePed: Record<string, number>; // peds/h per sidewalk end at gate node
  gateBike: Record<string, number>;
  pois: Poi[];
  busRoutes: BusRoute[];
  profiles: { car: number[]; ped: number[]; bike: number[]; bus: number[] };
  busLaneHours: [number, number];
  scenarios: ScenarioDef[];
  fieldCheck: string[];
}

export interface ScenarioDef {
  id: string; name: string; short: string; description: string;
  links?: Record<string, { strips?: Strip[]; oneway?: 'ab' | 'ba' | 'two' | 'none' }>;
  /** apply strips to every link of a street (by name), in the street's reference orientation */
  streets?: Record<string, { template?: TemplateStrip[]; oneway?: 'ab' | 'ba' | 'two' | 'none' | 'reverse'; speed?: number }>;
  bans?: string[];
  signals?: Record<string, SignalPlan | 'auto' | 'none'>;
}

export const DEFAULT_DEMAND: DemandParams = {
  hour: 18, carScale: 1, pedScale: 1, bikeScale: 1, busOccupancy: 40, carOccupancy: 1.25,
  sidewalkCycling: 0.3, deliveriesPerHour: 4, cafe: 1,
};
