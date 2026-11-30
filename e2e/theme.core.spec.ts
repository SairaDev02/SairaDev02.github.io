// The Theme's pure core (src/scripts/theme-state.ts), checked without a browser: every pair
// of state and event, then seeded random event sequences. The reference below models the
// page as it is: the theme on the page and the queue of view-transition swaps not yet run.
import { expect, test } from '@playwright/test';
import {
  appliedOf,
  type Choice,
  parseStoredChoice,
  resolve,
  storedValue,
  type Theme,
  type ThemeEffect,
  type ThemeEvent,
  type ThemeState,
  transition,
} from '../src/scripts/theme-state';

const CHOICES: Choice[] = ['light', 'dark', 'system'];
const THEMES: Theme[] = ['light', 'dark'];

const states: ThemeState[] = CHOICES.flatMap((choice) =>
  THEMES.flatMap((device) => [
    { kind: 'settled', choice, device } as const,
    { kind: 'diverged', choice, device } as const,
    ...THEMES.flatMap((applied) =>
      THEMES.flatMap((to) => [1, 2].map((pending) => ({ kind: 'swapping', choice, device, applied, to, pending }) as const)),
    ),
  ]),
);

const events: ThemeEvent[] = [
  ...CHOICES.map((choice) => ({ kind: 'choose', choice }) as const),
  ...THEMES.map((device) => ({ kind: 'deviceChanged', device }) as const),
  ...THEMES.map((theme) => ({ kind: 'swapped', theme }) as const),
];

/** The page as the reference sees it: what it shows, and the swaps still to run. */
interface Page {
  choice: Choice;
  device: Theme;
  shown: Theme;
  queue: Theme[];
}

const pageOf = (s: ThemeState): Page => ({
  choice: s.choice,
  device: s.device,
  shown: appliedOf(s),
  queue: s.kind === 'swapping' ? Array<Theme>(s.pending).fill(s.to) : [],
});

/** Today's behaviour: a change asks for a swap only when the page shows another theme. */
function reference(p: Page, e: ThemeEvent): { page: Page; effects: ThemeEffect[] } {
  const request = (page: Page, prefix: ThemeEffect[]) => {
    const theme = resolve(page.choice, page.device);
    if (theme === page.shown) return { page, effects: prefix };
    return { page: { ...page, queue: [...page.queue, theme] }, effects: [...prefix, { kind: 'swap', theme } as const] };
  };
  switch (e.kind) {
    case 'choose':
      return request({ ...p, choice: e.choice }, [{ kind: 'store', choice: e.choice }]);
    case 'deviceChanged':
      return p.choice === 'system' ? request({ ...p, device: e.device }, []) : { page: { ...p, device: e.device }, effects: [] };
    case 'swapped':
      return { page: { ...p, shown: e.theme, queue: p.queue.slice(1) }, effects: [] };
  }
}

/** Whether `s` is the state for `p`: the reference's page, with no data a state cannot have. */
function matches(s: ThemeState, p: Page): boolean {
  if (s.choice !== p.choice || s.device !== p.device || appliedOf(s) !== p.shown) return false;
  if (p.queue.length === 0) return s.kind === (resolve(p.choice, p.device) === p.shown ? 'settled' : 'diverged');
  return s.kind === 'swapping' && s.pending === p.queue.length && s.to === p.queue[p.queue.length - 1];
}

const label = (x: unknown) => JSON.stringify(x);

test('every state and event gives the reference result', () => {
  let pairs = 0;
  for (const s of states) {
    for (const e of events) {
      const out = transition(s, e);
      // A queue is all one theme here, so the swapping state's `to` stands for all of it.
      const want = reference(pageOf(s), e);
      expect(matches(out.state, want.page), `${label(s)} + ${label(e)} → ${label(out.state)}, want ${label(want.page)}`).toBe(true);
      expect(out.effects, `${label(s)} + ${label(e)}`).toEqual(want.effects);
      pairs++;
    }
  }
  // 60 states (3 choices, 2 devices, 10 per pair) by 7 events.
  expect(pairs).toBe(60 * 7);
});

test('every state reaches rest once its swaps have run', () => {
  for (const s of states) {
    let state = s;
    while (state.kind === 'swapping') state = transition(state, { kind: 'swapped', theme: state.to }).state;
    expect(['settled', 'diverged'], label(s)).toContain(state.kind);
    // From rest, choosing the theme on the page settles it.
    expect(transition(state, { kind: 'choose', choice: appliedOf(state) }).state.kind, label(s)).toBe('settled');
  }
});

test('the stored-choice codec reads only light and dark, and System removes the key', () => {
  expect(parseStoredChoice(null)).toEqual({ ok: true, choice: 'system' });
  expect(parseStoredChoice('light')).toEqual({ ok: true, choice: 'light' });
  expect(parseStoredChoice('dark')).toEqual({ ok: true, choice: 'dark' });
  for (const raw of ['system', 'Dark', '', 'sepia', ' dark']) expect(parseStoredChoice(raw)).toEqual({ ok: false, raw });
  for (const choice of CHOICES) {
    const value = storedValue(choice);
    expect(value === null ? 'system' : value).toBe(choice);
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

test(`seeded event fuzz: ${SEEDS} sequences of ${LENGTH} events, swaps run in order`, () => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const next = rng(seed);
    let state: ThemeState = { kind: 'settled', choice: 'system', device: 'light' };
    let page = pageOf(state);
    for (let step = 0; step < LENGTH; step++) {
      // A swap can only run when one is queued, and it shows the theme it was asked for.
      const pick = Math.floor(next() * 6);
      const e: ThemeEvent =
        pick < 3
          ? { kind: 'choose', choice: CHOICES[pick] }
          : pick < 5
            ? { kind: 'deviceChanged', device: THEMES[pick - 3] }
            : page.queue.length
              ? { kind: 'swapped', theme: page.queue[0] }
              : { kind: 'choose', choice: 'system' };
      const out = transition(state, e);
      const want = reference(page, e);
      if (!matches(out.state, want.page) || label(out.effects) !== label(want.effects)) {
        throw new Error(`seed ${seed}, step ${step}: ${label(state)} + ${label(e)} → ${label(out)}, want ${label(want)}`);
      }
      state = out.state;
      page = want.page;
    }
    // Once input stops and the pending swaps run, the machine is at rest.
    // Each swap that runs takes one off `pending`, so rest comes within that many swaps.
    for (let left = state.kind === 'swapping' ? state.pending : 0; state.kind === 'swapping'; left--) {
      if (left === 0) throw new Error(`seed ${seed}: no rest after the pending swaps ran`);
      state = transition(state, { kind: 'swapped', theme: state.to }).state;
    }
  }
});
