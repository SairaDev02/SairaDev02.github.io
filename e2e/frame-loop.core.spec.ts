// The frame loop's pure core (src/scripts/render/canvas.ts), checked without a browser: every
// pair of state and event over a small domain, a check that every state comes to rest, then
// seeded random event sequences. The reference below is the loop as it was written before
// it became a state machine: loose flags, updated by plain functions.
import { expect, test } from '@playwright/test';
import { INITIAL, type LoopEffect, type LoopEvent, type LoopState, transition } from '../src/scripts/render/canvas';

/** The old closure's variables. `raf` is whether a tick is scheduled; `stopped` is whether
 * stop() ran, after which the page sends no input, screen or tab changes and no ticks. */
interface Flags {
  visible: boolean;
  awake: boolean;
  raf: boolean;
  running: boolean;
  again: boolean;
  fresh: boolean;
  last: number;
  cost: number;
  stopped: boolean;
}

const COST_SPACING = 2;

/** The old closure, function for function. Effects are logged where it called the page. */
function reference(f: Flags, e: LoopEvent): { flags: Flags; effects: LoopEffect[] } {
  const g = { ...f };
  const effects: LoopEffect[] = [];
  const draw = (now: number) => {
    g.fresh = true;
    g.again = g.running;
    if (!g.running) {
      g.running = true;
      effects.push({ kind: 'runFrame', now, awake: g.awake });
    }
  };
  const start = (canLoop: boolean) => {
    if (!g.raf && g.awake && g.visible && canLoop) {
      g.raf = true;
      effects.push({ kind: 'requestTick' });
    }
  };
  const pause = () => {
    if (g.raf) effects.push({ kind: 'cancelTick' });
    g.raf = false;
    g.fresh = false;
  };
  const unwatch = () => effects.push({ kind: 'unwatchInput' });
  switch (e.kind) {
    case 'wake':
      if (g.stopped) break;
      g.awake = true;
      unwatch();
      start(e.canLoop);
      break;
    case 'shown':
      if (g.stopped) break;
      g.visible = true;
      if (!g.fresh) draw(e.now);
      start(e.canLoop);
      break;
    case 'offscreen':
      if (g.stopped) break;
      g.visible = false;
      pause();
      break;
    case 'tabHidden':
      if (g.stopped) break;
      pause();
      break;
    case 'tabShown':
      if (g.stopped) break;
      start(e.canLoop);
      break;
    case 'redraw':
      draw(e.now);
      break;
    case 'tick':
      // A tick only arrives while one is scheduled.
      if (!g.raf) break;
      effects.push({ kind: 'requestTick' });
      if (g.running || e.now - g.last < Math.max(1000 / e.fps, COST_SPACING * g.cost) - 2) break;
      g.last = e.now;
      g.running = true;
      effects.push({ kind: 'runFrame', now: e.now, awake: g.awake });
      break;
    case 'frameDone':
      // Only a running frame finishes.
      if (!g.running) break;
      g.running = false;
      g.cost = g.cost ? 0.8 * g.cost + 0.2 * e.spent : e.spent;
      if (g.again) draw(e.now);
      break;
    case 'frameFailed':
      // The cost update and the queued redraw are skipped, and `again` is left as it was.
      if (!g.running) break;
      g.running = false;
      break;
    case 'stop':
      pause();
      unwatch();
      effects.push({ kind: 'disconnect' });
      g.stopped = true;
      break;
  }
  return { flags: g, effects };
}

const toFlags = (s: LoopState): Flags => ({
  visible: s.visible,
  awake: s.phase.kind === 'stopped' ? s.phase.awake : s.phase.kind !== 'asleep',
  raf: s.phase.kind === 'looping',
  running: s.drawing.kind === 'drawing',
  again: s.drawing.kind === 'drawing' ? s.drawing.again : s.drawing.owed,
  fresh: s.fresh,
  last: s.last,
  cost: s.cost,
  stopped: s.phase.kind === 'stopped',
});

const fromFlags = (f: Flags): LoopState => ({
  phase: f.stopped ? { kind: 'stopped', awake: f.awake } : !f.awake ? { kind: 'asleep' } : f.raf ? { kind: 'looping' } : { kind: 'idle' },
  drawing: f.running ? { kind: 'drawing', again: f.again } : { kind: 'ready', owed: f.again },
  visible: f.visible,
  fresh: f.fresh,
  last: f.last,
  cost: f.cost,
});

const BOOLS = [false, true];

/** Every state over a small domain: the phases (and what a stopped loop was), the drawing
 * states (with and without a redraw owed), screen, freshness, a past tick and a frame cost.
 * A scheduled tick needs an awake loop, so an asleep loop has none. */
const states: LoopState[] = [
  { kind: 'asleep' },
  { kind: 'idle' },
  { kind: 'looping' },
  { kind: 'stopped', awake: false },
  { kind: 'stopped', awake: true },
].flatMap((phase) =>
  ([{ kind: 'ready', owed: false }, { kind: 'ready', owed: true }, { kind: 'drawing', again: false }, { kind: 'drawing', again: true }] as const).flatMap(
    (drawing) =>
      BOOLS.flatMap((visible) =>
        BOOLS.flatMap((fresh) =>
          [0, 100].flatMap((last) => [0, 40].map((cost) => ({ phase, drawing, visible, fresh, last, cost }) as LoopState)),
        ),
      ),
  ),
);

const events: LoopEvent[] = [
  ...BOOLS.map((canLoop) => ({ kind: 'wake', canLoop }) as const),
  ...BOOLS.map((canLoop) => ({ kind: 'shown', canLoop, now: 500 }) as const),
  { kind: 'offscreen' },
  { kind: 'tabHidden' },
  ...BOOLS.map((canLoop) => ({ kind: 'tabShown', canLoop }) as const),
  { kind: 'redraw', now: 500 },
  // Against last = 100: too soon at 110 for either cost, far enough at 1000, and between
  // the two limits at 150 (30 fps allows it, a frame cost of 40 does not).
  ...[110, 150, 1000].map((now) => ({ kind: 'tick', now, fps: 30 }) as const),
  // 20 ms on: too soon at 30 fps, far enough at 60 fps (so a loop that ignores fps fails).
  { kind: 'tick', now: 120, fps: 60 },
  { kind: 'frameDone', spent: 10, now: 500 },
  { kind: 'frameFailed' },
  { kind: 'stop' },
];

const label = (x: unknown) => JSON.stringify(x);

test('every state and event gives the reference result', () => {
  let pairs = 0;
  for (const s of states) {
    for (const e of events) {
      const { state, effects } = transition(s, e);
      const want = reference(toFlags(s), e);
      expect(state, `${label(s)} + ${label(e)}`).toEqual(fromFlags(want.flags));
      expect(effects, `${label(s)} + ${label(e)}`).toEqual(want.effects);
      pairs++;
    }
  }
  // Every phase, drawing, screen, freshness, last tick and cost, by 16 events.
  expect(pairs).toBe(5 * 4 * 2 * 2 * 2 * 2 * 16);
});

const frameEnds: LoopEvent[] = [
  { kind: 'frameDone', spent: 5, now: 2000 },
  { kind: 'frameFailed' },
];

/** What is left when the page stops sending input: finishes every frame in flight, and the
 * redraw each one was owed. Returns null if it does not end. */
function finishFrames(start: LoopState, end: LoopEvent): LoopState | null {
  let state = start;
  for (let i = 0; i < 10; i++) {
    if (state.drawing.kind === 'ready') return state;
    state = transition(state, end).state;
  }
  return null;
}

test('every state reaches rest: no tick scheduled and no frame drawing', () => {
  for (const s of states) {
    for (const end of frameEnds) {
      // Off screen is the input that ends the loop; a stopped loop has none left to end.
      const left = transition(s, { kind: 'offscreen' }).state;
      const rest = finishFrames(left, end);
      expect(rest, `${label(s)} + ${label(end)}: frames never finish`).not.toBeNull();
      expect(rest!.phase.kind, label(s)).not.toBe('looping');
      expect(rest!.drawing.kind, label(s)).toBe('ready');
    }
    // A frame that ends once input stops is not followed by another tick.
    const stopped = transition(s, { kind: 'stop' }).state;
    expect(stopped.phase.kind).toBe('stopped');
    expect(finishFrames(stopped, frameEnds[0])?.drawing.kind, label(s)).toBe('ready');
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

const SEEDS = Number(process.env.FUZZ_SEEDS) || 30000;
const LENGTH = 60;

test(`seeded event fuzz: ${SEEDS} sequences of ${LENGTH} events`, () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const next = rng(seed);
    const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)];
    let state = INITIAL;
    let flags = toFlags(state);
    let now = 0;
    for (let step = 0; step < LENGTH; step++) {
      now += Math.floor(next() * 80);
      const base = pick(events);
      // Clock and cost vary with the sequence; nine in ten drawn stops are skipped, so most
      // runs stop at some point but not at once.
      const e: LoopEvent =
        base.kind === 'tick' ? { ...base, now }
        : base.kind === 'frameDone' ? { ...base, spent: Math.floor(next() * 60), now }
        : 'now' in base ? { ...base, now }
        : base;
      if (e.kind === 'stop' && next() < 0.9) continue;
      const out = transition(state, e);
      const want = reference(flags, e);
      const wantState = fromFlags(want.flags);
      if (label(out.state) !== label(wantState) || label(out.effects) !== label(want.effects)) {
        throw new Error(`seed ${seed}, step ${step}: ${label(state)} + ${label(e)} → ${label(out.state)} ${label(out.effects)}, want ${label(wantState)} ${label(want.effects)}`);
      }
      state = out.state;
      flags = want.flags;
    }
    // Once input stops, the loop comes to rest.
    const rest = finishFrames(transition(state, { kind: 'offscreen' }).state, frameEnds[seed % 2]);
    if (!rest || rest.phase.kind === 'looping' || rest.drawing.kind !== 'ready') {
      throw new Error(`seed ${seed}: no rest, ended in ${label(rest)}`);
    }
  }
});
