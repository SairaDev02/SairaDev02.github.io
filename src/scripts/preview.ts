// Preview: which Asset is shown as previewed. One at a time, and it changes nothing else.
//
// This module owns the Preview. The board's rows and the sensor view report what happens to
// them as events; `transition` decides what is shown, and nothing else writes it.
//
//   sendPreview(event) -> applies a row or view event; returns the effects for the caller
//                         to run (a second tap on the previewed Asset opens it).
//   getPreview()       -> the previewed Asset's index, or null.
//   onPreview(listener)-> calls `listener(index | null)` whenever the previewed Asset
//                         changes; returns an unsubscribe function.
//
// Two inputs can hold a Preview at once: keyboard focus on a row, and a pointer (a mouse or
// pen on a row or a marker, or a first tap on a marker). The one set last is shown. A
// Preview is never announced.

/** Where a pointer holds a Preview: on a board row, or on a marker in the sensor view. */
export type Via = 'row' | 'view';
export interface Pointer {
  index: number;
  via: Via;
}

export type PreviewState =
  | { kind: 'none' }
  | { kind: 'focus'; row: number }
  | { kind: 'pointer'; at: Pointer }
  /** Both inputs hold a Preview; `top` is the one set last, which is shown. */
  | { kind: 'both'; row: number; at: Pointer; top: 'focus' | 'pointer' }
  /**
   * Live bug P2, kept until its fix: an input still holds a Preview, but
   * another input's clear wiped it, so nothing is shown.
   */
  | { kind: 'hidden'; row: number; at: Pointer | null }
  | { kind: 'hidden'; row: null; at: Pointer };

export type PreviewEvent =
  /** A mouse or pen entered a board row. */
  | { kind: 'pointRow'; index: number }
  | { kind: 'leaveRow'; index: number }
  | { kind: 'focusRow'; index: number }
  | { kind: 'blurRow'; index: number }
  /** A mouse or pen is over a marker in the view. */
  | { kind: 'pointView'; index: number }
  /** A mouse or pen is over bare ground in the view, or left it. */
  | { kind: 'clearView' }
  /** A finger tapped a marker. */
  | { kind: 'tapView'; index: number }
  /** A finger tapped bare ground. */
  | { kind: 'tapGround' };

export type PreviewEffect = { kind: 'open'; index: number };

export const NONE: PreviewState = { kind: 'none' };

const assertNever = (value: never): never => {
  throw new Error(`Unhandled: ${JSON.stringify(value)}`);
};

/** The previewed Asset's index, or null. */
export function shownOf(state: PreviewState): number | null {
  switch (state.kind) {
    case 'none':
    case 'hidden':
      return null;
    case 'focus':
      return state.row;
    case 'pointer':
      return state.at.index;
    case 'both':
      return state.top === 'focus' ? state.row : state.at.index;
    default:
      return assertNever(state);
  }
}

const focusOf = (state: PreviewState): number | null =>
  state.kind === 'focus' || state.kind === 'both' || state.kind === 'hidden' ? state.row : null;
const pointerOf = (state: PreviewState): Pointer | null =>
  state.kind === 'pointer' || state.kind === 'both' || state.kind === 'hidden' ? state.at : null;

/** The state that holds `row` and `at` and shows the one named by `top`. */
function held(row: number | null, at: Pointer | null, top: 'focus' | 'pointer'): PreviewState {
  if (row !== null && at !== null) return { kind: 'both', row, at, top };
  if (row !== null) return { kind: 'focus', row };
  if (at !== null) return { kind: 'pointer', at };
  return NONE;
}

/** The state that holds `row` and `at` and shows nothing. */
function hidden(row: number | null, at: Pointer | null): PreviewState {
  if (row !== null) return { kind: 'hidden', row, at };
  if (at !== null) return { kind: 'hidden', row: null, at };
  return NONE;
}

/**
 * After an input let go: today, when the Preview it cleared was the one shown, nothing is
 * shown even if the other input still holds one (live bug P2).
 */
function released(state: PreviewState, row: number | null, at: Pointer | null, wasShown: boolean): PreviewState {
  if (wasShown || shownOf(state) === null) return hidden(row, at);
  return held(row, at, state.kind === 'both' ? state.top : row !== null ? 'focus' : 'pointer');
}

/** The next state for `event`, and the effects to run. Every state accepts every event. */
export function transition(state: PreviewState, event: PreviewEvent): { state: PreviewState; effects: PreviewEffect[] } {
  const row = focusOf(state);
  const at = pointerOf(state);
  const shown = shownOf(state);
  const next = (s: PreviewState, effects: PreviewEffect[] = []) => ({ state: s, effects });
  switch (event.kind) {
    case 'pointRow':
      return next(held(row, { index: event.index, via: 'row' }, 'pointer'));
    case 'pointView':
      return next(held(row, { index: event.index, via: 'view' }, 'pointer'));
    case 'focusRow':
      return next(held(event.index, at, 'focus'));
    case 'leaveRow': {
      // A row still focused is shown again.
      const rest = at?.via === 'row' && at.index === event.index ? null : at;
      return next(released(state, row, rest, false));
    }
    case 'blurRow': {
      // An Asset still under the pointer is shown again.
      const rest = row === event.index ? null : row;
      return next(released(state, rest, at, false));
    }
    case 'clearView':
      // Only a Preview the view itself set; a row's stays.
      if (at?.via !== 'view') return next(state);
      return next(released(state, row, null, true));
    case 'tapView':
      if (shown === event.index) return next(state, [{ kind: 'open', index: event.index }]);
      return next(held(row, { index: event.index, via: 'view' }, 'pointer'));
    case 'tapGround':
      return next(released(state, row, at?.via === 'view' ? null : at, true));
    default:
      return assertNever(event);
  }
}

// ---------- the shell: the page's one Preview ----------

let current: PreviewState = NONE;
const listeners = new Set<(index: number | null) => void>();

export const getPreview = () => shownOf(current);

/** Applies `event`; listeners run only when the previewed Asset changes. Returns the effects to run. */
export function sendPreview(event: PreviewEvent): PreviewEffect[] {
  const before = shownOf(current);
  const { state, effects } = transition(current, event);
  current = state;
  const after = shownOf(state);
  if (after !== before) for (const listener of listeners) listener(after);
  return effects;
}

/** Calls `listener` whenever the previewed Asset changes. Returns a function that stops it. */
export const onPreview = (listener: (index: number | null) => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
