// The Preview's pure core (src/scripts/preview.ts), checked without a browser: every pair of
// state and event over a small domain, then seeded random event sequences. The reference
// below says what the Preview should show in words a person would use: each input holds the
// Asset it last named, and the input set last is shown.
import { expect, test } from '@playwright/test';
import { NONE, type Pointer, type PreviewEvent, type PreviewState, shownOf, transition } from '../src/scripts/preview';

const INDEXES = [0, 1];
const VIAS = ['row', 'view'] as const;
const pointers: Pointer[] = INDEXES.flatMap((index) => VIAS.map((via) => ({ index, via })));

/** Every state over Assets 0 and 1. */
const states: PreviewState[] = [
  NONE,
  ...INDEXES.map((row) => ({ kind: 'focus', row }) as const),
  ...pointers.map((at) => ({ kind: 'pointer', at }) as const),
  ...INDEXES.flatMap((row) => pointers.flatMap((at) => (['focus', 'pointer'] as const).map((top) => ({ kind: 'both', row, at, top }) as const))),
  ...INDEXES.flatMap((row) => [null, ...pointers].map((at) => ({ kind: 'hidden', row, at }) as const)),
  ...pointers.map((at) => ({ kind: 'hidden', row: null, at }) as const),
];

const events: PreviewEvent[] = [
  ...INDEXES.flatMap((index) =>
    (['pointRow', 'leaveRow', 'focusRow', 'blurRow', 'pointView', 'tapView'] as const).map((kind) => ({ kind, index })),
  ),
  { kind: 'clearView' },
  { kind: 'tapGround' },
];

/** A state's held inputs and whether it shows anything: the reference's view of it. */
interface Holds {
  row: number | null;
  at: Pointer | null;
  /** The input set last, or null when nothing is shown although an input holds one. */
  top: 'focus' | 'pointer' | null;
}

const holdsOf = (s: PreviewState): Holds => {
  switch (s.kind) {
    case 'none':
      return { row: null, at: null, top: null };
    case 'focus':
      return { row: s.row, at: null, top: 'focus' };
    case 'pointer':
      return { row: null, at: s.at, top: 'pointer' };
    case 'both':
      return { row: s.row, at: s.at, top: s.top };
    case 'hidden':
      return { row: s.row, at: s.at, top: null };
  }
};

const shownBy = (h: Holds) => (h.top === 'focus' ? h.row : h.top === 'pointer' ? h.at!.index : null);

/**
 * What the Preview should do. Today a clear that removes the shown Asset leaves nothing
 * shown, even when the other input still holds one (live bugs P1-P3, kept until fixed).
 */
function reference(h: Holds, e: PreviewEvent): { holds: Holds; open: number | null } {
  const shown = shownBy(h);
  const release = (row: number | null, at: Pointer | null, wasShown: boolean): Holds => {
    const top = row === null && at === null ? null : wasShown || h.top === null ? null : row !== null && at !== null ? h.top : row !== null ? 'focus' : 'pointer';
    return { row, at, top };
  };
  switch (e.kind) {
    case 'pointRow':
      return { holds: { row: h.row, at: { index: e.index, via: 'row' }, top: 'pointer' }, open: null };
    case 'pointView':
      return { holds: { row: h.row, at: { index: e.index, via: 'view' }, top: 'pointer' }, open: null };
    case 'focusRow':
      return { holds: { row: e.index, at: h.at, top: 'focus' }, open: null };
    case 'leaveRow': {
      // P1 fixed: a row still focused is shown again once the pointer leaves.
      const at = h.at?.via === 'row' && h.at.index === e.index ? null : h.at;
      return { holds: release(h.row, at, false), open: null };
    }
    case 'blurRow':
      // P3 fixed: a pointer still on an Asset is shown again once the focused row blurs.
      return { holds: release(h.row === e.index ? null : h.row, h.at, false), open: null };
    case 'clearView':
      return { holds: h.at?.via === 'view' ? release(h.row, null, true) : h, open: null };
    case 'tapView':
      if (shown === e.index) return { holds: h, open: e.index };
      return { holds: { row: h.row, at: { index: e.index, via: 'view' }, top: 'pointer' }, open: null };
    case 'tapGround':
      return { holds: release(h.row, h.at?.via === 'view' ? null : h.at, true), open: null };
  }
}

/** A variant carries only its own data: no empty hold, no Asset outside the board. */
function wellFormed(s: PreviewState): boolean {
  const ok = (n: number) => Number.isInteger(n) && n >= 0;
  switch (s.kind) {
    case 'none':
      return true;
    case 'focus':
      return ok(s.row);
    case 'pointer':
      return ok(s.at.index);
    case 'both':
      return ok(s.row) && ok(s.at.index);
    case 'hidden':
      return (s.row === null || ok(s.row)) && (s.at === null || ok(s.at.index)) && (s.row !== null || s.at !== null);
  }
}

const label = (x: unknown) => JSON.stringify(x);

test('every state and event gives the reference result', () => {
  let pairs = 0;
  for (const s of states) {
    for (const e of events) {
      const { state, effects } = transition(s, e);
      const want = reference(holdsOf(s), e);
      expect(wellFormed(state), `${label(s)} + ${label(e)} → ${label(state)}`).toBe(true);
      expect(holdsOf(state), `${label(s)} + ${label(e)}`).toEqual(want.holds);
      expect(effects, `${label(s)} + ${label(e)}`).toEqual(want.open === null ? [] : [{ kind: 'open', index: want.open }]);
      expect(shownOf(state)).toBe(shownBy(want.holds));
      pairs++;
    }
  }
  expect(pairs).toBe(states.length * events.length);
});

test('every state reaches rest (nothing held) by letting go of each input', () => {
  for (const s of states) {
    let state = s;
    const h = holdsOf(s);
    if (h.at?.via === 'row') state = transition(state, { kind: 'leaveRow', index: h.at.index }).state;
    if (h.at?.via === 'view') state = transition(state, { kind: 'clearView' }).state;
    if (h.row !== null) state = transition(state, { kind: 'blurRow', index: h.row }).state;
    expect(state, label(s)).toEqual(NONE);
  }
});

/** Mulberry32: a small seeded generator, so a failing sequence can be replayed by its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEEDS = Number(process.env.FUZZ_SEEDS) || 200;
const LENGTH = 60;
const fuzzEvents: PreviewEvent[] = [...events, ...[2, 3].map((index) => ({ kind: 'pointView', index }) as const)];

test(`seeded event fuzz: ${SEEDS} sequences of ${LENGTH} events`, () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const next = rng(seed);
    let state: PreviewState = NONE;
    let holds = holdsOf(state);
    for (let step = 0; step < LENGTH; step++) {
      const e = fuzzEvents[Math.floor(next() * fuzzEvents.length)];
      const out = transition(state, e);
      const want = reference(holds, e);
      if (!wellFormed(out.state) || label(holdsOf(out.state)) !== label(want.holds)) {
        throw new Error(`seed ${seed}, step ${step}: ${label(state)} + ${label(e)} → ${label(out.state)}, want ${label(want.holds)}`);
      }
      state = out.state;
      holds = want.holds;
    }
    // Once input stops, letting go of every input brings the Preview to rest.
    const h = holdsOf(state);
    if (h.at?.via === 'row') state = transition(state, { kind: 'leaveRow', index: h.at.index }).state;
    if (h.at?.via === 'view') state = transition(state, { kind: 'clearView' }).state;
    if (h.row !== null) state = transition(state, { kind: 'blurRow', index: h.row }).state;
    if (state.kind !== 'none') throw new Error(`seed ${seed}: no rest, ended in ${label(state)}`);
  }
});
