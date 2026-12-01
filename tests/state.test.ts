import { describe, it, expect } from 'vitest';
import { History, encodeState, decodeState, parseHash } from '../src/app/state';

describe('scenario state', () => {
  it('round-trips through the address bar, Hebrew and numbers included', () => {
    const s = { scen: 'mine', set: { diz: { fwd: 0, back: 2, name: 'דיזנגוף' } }, carScale: 1.15, pts: [[1.2, -3.4]] };
    const enc = encodeState(s);
    expect(enc).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeState(enc)).toEqual(s);
    expect(decodeState('not base64!')).toBeNull();
  });
  it('reads the route and the shared state from the hash', () => {
    expect(parseHash('#eran-lanes?s=abc')).toEqual({ route: 'eran-lanes', s: 'abc' });
    expect(parseHash('#nevim')).toEqual({ route: 'nevim', s: null });
  });
  it('undo and redo walk the history; a new change clears redo', () => {
    const H = new History({ v: 0 });
    H.push({ v: 1 }); H.push({ v: 2 });
    expect(H.push({ v: 2 })).toBe(false);
    expect(H.undo()).toEqual({ v: 1 });
    expect(H.undo()).toEqual({ v: 0 });
    expect(H.undo()).toBeNull();
    expect(H.redo()).toEqual({ v: 1 });
    H.push({ v: 5 });
    expect(H.canRedo).toBe(false);
    expect(H.undo()).toEqual({ v: 1 });
  });
});
