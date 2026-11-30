// The theme shell: reads the header's System / Light / Dark radios, storage and the
// device's prefers-color-scheme, sends them to the Theme's owner (theme-state.ts), and runs
// the effects it returns. It writes the root's data-theme after load.
//
// The pre-paint script (theme-init.js) sets the first value. The choice lives in
// localStorage under `theme` as `light` or `dark`; System removes the key. Storage failures
// fall back to System, silently.
//
// Subscribing (for the scenes): call `onThemeChange(listener)`. The
// listener runs after the attribute has changed, inside the view transition when one is
// used, so a scene re-reads its colours from the new custom properties and redraws. It is
// the document event `themechange` with `detail: { theme: 'light' | 'dark' }`. It fires
// only when the resolved theme changes, not on first load: read `currentTheme()` then.
import { appliedOf, boot, type Choice, KEY, parseStoredChoice, storedValue, type Theme, type ThemeEffect, type ThemeEvent, type ThemeState, transition } from './theme-state';

export type { Theme } from './theme-state';

const isChoice = (value: string): value is Choice => value === 'light' || value === 'dark' || value === 'system';
const isTheme = (value: unknown): value is Theme => value === 'light' || value === 'dark';

const EVENT = 'themechange';
const root = document.documentElement;
const device = matchMedia('(prefers-color-scheme: dark)');
const deviceTheme = (): Theme => (device.matches ? 'dark' : 'light');

let state: ThemeState = (() => {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // Storage blocked: System.
  }
  const stored = parseStoredChoice(raw);
  // A value this site never writes (another page on the origin may use the key): System.
  return boot(stored.ok ? stored.choice : 'system', deviceTheme(), root.dataset.theme === 'dark' ? 'dark' : 'light');
})();

/** The theme now applied to the page. */
export const currentTheme = (): Theme => appliedOf(state);

/** Calls `listener` whenever the resolved theme changes. Returns a function that stops it. */
export const onThemeChange = (listener: (theme: Theme) => void) => {
  const handler = (e: Event) => {
    if (e instanceof CustomEvent && isTheme(e.detail?.theme)) listener(e.detail.theme);
  };
  document.addEventListener(EVENT, handler);
  return () => document.removeEventListener(EVENT, handler);
};

const assertNever = (value: never): never => {
  throw new Error(`Unhandled: ${JSON.stringify(value)}`);
};

function send(event: ThemeEvent) {
  const out = transition(state, event);
  state = out.state;
  for (const effect of out.effects) run(effect);
}

function run(effect: ThemeEffect) {
  switch (effect.kind) {
    case 'store': {
      const value = storedValue(effect.choice);
      try {
        if (value === null) localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, value);
      } catch {
        // Storage blocked: the choice holds for this visit only.
      }
      return;
    }
    case 'swap': {
      const { theme } = effect;
      const swap = () => {
        root.dataset.theme = theme;
        send({ kind: 'swapped', theme });
        document.dispatchEvent(new CustomEvent(EVENT, { detail: { theme } }));
      };
      if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) swap();
      else document.startViewTransition(swap);
      return;
    }
    default:
      assertNever(effect);
  }
}

const radios = document.querySelectorAll<HTMLInputElement>('input[name="theme"]');
for (const radio of radios) radio.checked = radio.value === state.choice;
for (const radio of radios) {
  radio.addEventListener('change', () => {
    if (!radio.checked || !isChoice(radio.value)) return;
    send({ kind: 'choose', choice: radio.value });
  });
}
device.addEventListener('change', () => send({ kind: 'deviceChanged', device: deviceTheme() }));
