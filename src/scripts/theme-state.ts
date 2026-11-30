// The Theme's state: the visitor's choice, the device scheme, and the theme on the page,
// with the one transition function that changes them. No DOM here: theme.ts is the shell
// that reads the radios, storage and the device, and runs the effects returned.
//
// The page swaps themes inside a view transition, whose update callback runs later. Between
// the request and the callback the page still shows the old theme: that is `swapping`.

export type Theme = 'light' | 'dark';
export type Choice = Theme | 'system';

export type ThemeState =
  /** The page shows the theme the choice resolves to. */
  | { kind: 'settled'; choice: Choice; device: Theme }
  /** Swaps to `to` were requested; `pending` of them have not run yet. The page shows `applied`. */
  | { kind: 'swapping'; choice: Choice; device: Theme; applied: Theme; to: Theme; pending: number }
  /**
   * Live bug T1, kept (its fix was not approved): a second change arrived while a swap was
   * pending and was dropped, so the page shows a theme the choice does not resolve to,
   * until the next change. The page shows the other theme.
   */
  | { kind: 'diverged'; choice: Choice; device: Theme };

export type ThemeEvent =
  | { kind: 'choose'; choice: Choice }
  | { kind: 'deviceChanged'; device: Theme }
  /** A swap's update callback ran: the page now shows `theme`. */
  | { kind: 'swapped'; theme: Theme };

export type ThemeEffect =
  /** Store the choice (System removes the key). */
  | { kind: 'store'; choice: Choice }
  /** Show `theme` on the page and notify subscribers, then send `swapped`. */
  | { kind: 'swap'; theme: Theme };

const assertNever = (value: never): never => {
  throw new Error(`Unhandled: ${JSON.stringify(value)}`);
};

/** The storage key, shared with the pre-paint copy in theme-init.js. */
export const KEY = 'theme';

/**
 * Reads the stored value. Only `light` and `dark` are choices; a missing key means System.
 * Anything else (another page on this origin may use the key) is a parse failure, which the
 * caller treats as System.
 */
export function parseStoredChoice(raw: string | null): { ok: true; choice: Choice } | { ok: false; raw: string } {
  if (raw === null) return { ok: true, choice: 'system' };
  if (raw === 'light' || raw === 'dark') return { ok: true, choice: raw };
  return { ok: false, raw };
}

/** The value to store for a choice: null removes the key. */
export const storedValue = (choice: Choice): Theme | null => (choice === 'system' ? null : choice);

export const resolve = (choice: Choice, device: Theme): Theme => (choice === 'system' ? device : choice);

const other = (theme: Theme): Theme => (theme === 'dark' ? 'light' : 'dark');

/** The theme on the page. */
export function appliedOf(state: ThemeState): Theme {
  switch (state.kind) {
    case 'settled':
      return resolve(state.choice, state.device);
    case 'swapping':
      return state.applied;
    case 'diverged':
      return other(resolve(state.choice, state.device));
    default:
      return assertNever(state);
  }
}

/** The state at load: the pre-paint script has already put `applied` on the page. */
export const boot = (choice: Choice, device: Theme, applied: Theme): ThemeState => rest(choice, device, applied);

/** No swap pending: settled when the page shows what the choice resolves to. */
function rest(choice: Choice, device: Theme, applied: Theme): ThemeState {
  return { kind: resolve(choice, device) === applied ? 'settled' : 'diverged', choice, device };
}

/** Asks for the resolved theme: a swap when the page shows another one. */
function apply(state: ThemeState, choice: Choice, device: Theme): { state: ThemeState; effects: ThemeEffect[] } {
  const theme = resolve(choice, device);
  const applied = appliedOf(state);
  if (theme === applied) {
    // The page already shows it. A pending swap still runs (live bug T1 when it differs).
    if (state.kind === 'swapping') return { state: { ...state, choice, device }, effects: [] };
    return { state: rest(choice, device, applied), effects: [] };
  }
  const pending = state.kind === 'swapping' ? state.pending + 1 : 1;
  return {
    state: { kind: 'swapping', choice, device, applied, to: theme, pending },
    effects: [{ kind: 'swap', theme }],
  };
}

/** The next state for `event`, and the effects to run in order. Every state accepts every event. */
export function transition(state: ThemeState, event: ThemeEvent): { state: ThemeState; effects: ThemeEffect[] } {
  switch (event.kind) {
    case 'choose': {
      const out = apply(state, event.choice, state.device);
      return { state: out.state, effects: [{ kind: 'store', choice: event.choice }, ...out.effects] };
    }
    case 'deviceChanged':
      // The device scheme matters only on System.
      if (state.choice !== 'system') {
        // The page keeps its theme; only the stored device scheme changes.
        if (state.kind === 'swapping') return { state: { ...state, device: event.device }, effects: [] };
        return { state: rest(state.choice, event.device, appliedOf(state)), effects: [] };
      }
      return apply(state, state.choice, event.device);
    case 'swapped': {
      if (state.kind === 'swapping' && state.pending > 1) {
        return { state: { ...state, applied: event.theme, pending: state.pending - 1 }, effects: [] };
      }
      return { state: rest(state.choice, state.device, event.theme), effects: [] };
    }
    default:
      return assertNever(event);
  }
}
