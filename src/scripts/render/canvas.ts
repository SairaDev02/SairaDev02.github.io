// DOM plumbing for the pixel-grid canvases (the sensor view and the background field):
// whole-pixel sizing, and a frame loop capped at 30 fps that waits for the first input,
// slows down when frames are expensive, and pauses off screen and in hidden tabs.

export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Shows a canvas holding a `w` x `h` grid at `k` device pixels per grid pixel: its CSS
 * box is a whole number of device pixels, whatever the device pixel ratio `dpr`.
 */
export function sizeToGrid(canvas: HTMLCanvasElement, w: number, h: number, k: number, dpr: number) {
  canvas.style.width = `${(w * k) / dpr}px`;
  canvas.style.height = `${(h * k) / dpr}px`;
}

/**
 * Lets the browser handle pending input and paint before the caller continues, so a long
 * stretch of setup runs as several short tasks. Uses scheduler.yield() where available.
 */
function yieldToMain(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return scheduler?.yield ? scheduler.yield() : new Promise((resolve) => setTimeout(resolve, 0));
}

/** Input that shows a person is on the page; the first one starts the animation. */
const WAKE_EVENTS = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'scroll', 'touchstart'] as const;
/** Frames are spaced at least this many times their own cost apart, so on a slow device
 * rendering takes at most half the main thread and input still gets through. */
const COST_SPACING = 2;

/**
 * One frame as a sequence of steps. The loop yields to the main thread between steps, so
 * input and rendering get through during a frame that is long on a slow device.
 */
export type FrameSteps = Iterator<unknown, unknown>;

// ---------- the pure core: what the loop does, decided without a DOM ----------
//
// `transition(state, event)` is the one place the loop's state changes. The shell
// (`frameLoop`, below) turns what happens in the page into events, and runs the effects.

/** Whether the loop may run, and if so whether a tick is scheduled. */
export type LoopPhase =
  /** Before the first input: still frames only, no tick. */
  | { kind: 'asleep' }
  /** Awake but not looping: off screen, in a hidden tab, or under reduced motion. */
  | { kind: 'idle' }
  /** Awake, and a tick is scheduled. */
  | { kind: 'looping' }
  /** `stop()` ran: nothing is watched and no tick is scheduled. Only `redraw` and the
   * frame in flight still do anything; `awake` is what the phase was when it stopped. */
  | { kind: 'stopped'; awake: boolean };

/** Frames share the scene's buffers, so one at a time. */
export type Drawing =
  | { kind: 'ready'; owed: boolean }
  /** A frame is between its steps; `again` is set when a redraw was asked for meanwhile. */
  | { kind: 'drawing'; again: boolean };
// `owed` is a quirk kept as it was: a frame that throws leaves the `again` it had behind,
// and the next frame to finish draws once more because of it.

export interface LoopState {
  phase: LoopPhase;
  drawing: Drawing;
  /** On screen (IntersectionObserver). */
  visible: boolean;
  /** A frame was drawn since the canvas last came on screen. */
  fresh: boolean;
  /** Time of the last ticked frame, ms. */
  last: number;
  /** Smoothed cost of one frame, in ms of main-thread time (the sum of its steps). */
  cost: number;
}

/** `canLoop` is true when the tab is shown and motion is not reduced; whether the canvas is
 * on screen is the state's own. */
export type LoopEvent =
  /** The first input. */
  | { kind: 'wake'; canLoop: boolean }
  /** The canvas came on screen. */
  | { kind: 'shown'; canLoop: boolean; now: number }
  | { kind: 'offscreen' }
  | { kind: 'tabHidden' }
  | { kind: 'tabShown'; canLoop: boolean }
  | { kind: 'redraw'; now: number }
  | { kind: 'tick'; now: number; fps: number }
  /** The running frame finished its steps; `spent` is their summed cost. */
  | { kind: 'frameDone'; spent: number; now: number }
  /** The running frame threw. */
  | { kind: 'frameFailed' }
  | { kind: 'stop' };

export type LoopEffect =
  | { kind: 'requestTick' }
  | { kind: 'cancelTick' }
  /** Start a frame now. It is a still frame when the loop has not woken or motion is reduced. */
  | { kind: 'runFrame'; now: number; awake: boolean }
  | { kind: 'unwatchInput' }
  /** Stop observing the canvas and the tab. */
  | { kind: 'disconnect' };

export const INITIAL: LoopState = {
  phase: { kind: 'asleep' },
  drawing: { kind: 'ready', owed: false },
  visible: false,
  fresh: false,
  last: 0,
  cost: 0,
};

const assertNever = (value: never): never => {
  throw new Error(`Unhandled: ${JSON.stringify(value)}`);
};

interface Out {
  state: LoopState;
  effects: LoopEffect[];
}
const out = (state: LoopState, effects: LoopEffect[] = []): Out => ({ state, effects });

function awakeOf(phase: LoopPhase): boolean {
  switch (phase.kind) {
    case 'asleep':
      return false;
    case 'idle':
    case 'looping':
      return true;
    case 'stopped':
      return phase.awake;
    default:
      return assertNever(phase);
  }
}

/** A frame is asked for: run it now, or after the running one. Works in every phase. */
function draw(state: LoopState, now: number): Out {
  if (state.drawing.kind === 'drawing') return out({ ...state, fresh: true, drawing: { kind: 'drawing', again: true } });
  return out({ ...state, fresh: true, drawing: { kind: 'drawing', again: false } }, [
    { kind: 'runFrame', now, awake: awakeOf(state.phase) },
  ]);
}

/** Starts the ticks when awake, on screen and allowed to loop. */
function start(state: LoopState, canLoop: boolean): Out {
  if (state.phase.kind === 'idle' && state.visible && canLoop) {
    return out({ ...state, phase: { kind: 'looping' } }, [{ kind: 'requestTick' }]);
  }
  return out(state);
}

function pause(state: LoopState): Out {
  if (state.phase.kind === 'looping') return out({ ...state, phase: { kind: 'idle' }, fresh: false }, [{ kind: 'cancelTick' }]);
  return out({ ...state, fresh: false });
}

/**
 * The next state for `event`, and the effects to run in order. Every state accepts every
 * event. Once stopped, the loop ignores what the page can no longer send (input, screen and
 * tab changes, ticks), and a frame outcome with no frame running.
 */
export function transition(state: LoopState, event: LoopEvent): Out {
  const { phase, drawing } = state;
  switch (event.kind) {
    case 'wake': {
      if (phase.kind === 'stopped') return out(state);
      const awake: LoopState = { ...state, phase: phase.kind === 'asleep' ? { kind: 'idle' } : phase };
      const started = start(awake, event.canLoop);
      return out(started.state, [{ kind: 'unwatchInput' }, ...started.effects]);
    }
    case 'shown': {
      if (phase.kind === 'stopped') return out(state);
      const on = { ...state, visible: true };
      // Skip the frame when one was just drawn, as on page load, where setup draws first.
      const drawn = on.fresh ? out(on) : draw(on, event.now);
      const started = start(drawn.state, event.canLoop);
      return out(started.state, [...drawn.effects, ...started.effects]);
    }
    case 'offscreen':
      return phase.kind === 'stopped' ? out(state) : pause({ ...state, visible: false });
    case 'tabHidden':
      return phase.kind === 'stopped' ? out(state) : pause(state);
    case 'tabShown':
      return phase.kind === 'stopped' ? out(state) : start(state, event.canLoop);
    case 'redraw':
      // Draws off screen, asleep and after stop, too.
      return draw(state, event.now);
    case 'tick': {
      if (phase.kind !== 'looping') return out(state);
      const again: LoopEffect[] = [{ kind: 'requestTick' }];
      // Under reduced motion a loop already running keeps ticking: a tick does not look.
      if (drawing.kind === 'drawing') return out(state, again);
      if (event.now - state.last < Math.max(1000 / event.fps, COST_SPACING * state.cost) - 2) return out(state, again);
      return out({ ...state, last: event.now, drawing: { kind: 'drawing', again: drawing.owed } }, [
        ...again,
        { kind: 'runFrame', now: event.now, awake: true },
      ]);
    }
    case 'frameDone': {
      if (drawing.kind !== 'drawing') return out(state);
      const cost = state.cost ? 0.8 * state.cost + 0.2 * event.spent : event.spent;
      const ready: LoopState = { ...state, cost, drawing: { kind: 'ready', owed: false } };
      return drawing.again ? draw(ready, event.now) : out(ready);
    }
    case 'frameFailed':
      // The cost and the redraw asked for meanwhile are skipped: the loop goes on.
      if (drawing.kind !== 'drawing') return out(state);
      return out({ ...state, drawing: { kind: 'ready', owed: drawing.again } });
    case 'stop': {
      const stopped: LoopState = { ...state, phase: { kind: 'stopped', awake: awakeOf(phase) }, fresh: false };
      const cancel: LoopEffect[] = phase.kind === 'looping' ? [{ kind: 'cancelTick' }] : [];
      return out(stopped, [...cancel, { kind: 'unwatchInput' }, { kind: 'disconnect' }]);
    }
    default:
      return assertNever(event);
  }
}

// ---------- the shell: DOM wiring around the core ----------

/**
 * Calls `frame(seconds, still)` while the canvas is on screen and the tab is visible: at
 * most `fps` times a second, and less often when frames are expensive. It runs the
 * returned steps, if any, to the end before starting another frame.
 *
 * Until the first pointer, key, wheel, scroll or touch input it draws single still frames
 * only (on entering the screen and on `redraw()`), so loading the page costs one render
 * rather than a continuous loop. Under reduced motion it stays that way. `still` is true
 * for these single frames. `stop()` detaches everything.
 */
export function frameLoop(canvas: HTMLCanvasElement, frame: (t: number, still: boolean) => FrameSteps | void, fps = 30) {
  let state = INITIAL;
  /** The pending tick's handle. */
  let raf = 0;
  /** Frames drawn, shown as the canvas's data-frames for the end-to-end tests. */
  let drawn = 0;
  const canLoop = () => !document.hidden && !reducedMotion();
  const send = (event: LoopEvent) => {
    const result = transition(state, event);
    state = result.state;
    for (const effect of result.effects) perform(effect);
  };
  const run = async (now: number, awake: boolean) => {
    let spent = 0;
    try {
      const steps = frame(now / 1000, !awake || reducedMotion());
      for (;;) {
        const t0 = performance.now();
        const done = !steps || steps.next().done;
        spent += performance.now() - t0;
        if (done) break;
        await yieldToMain();
      }
    } catch (error) {
      // A frame that throws must not stop the loop for good.
      send({ kind: 'frameFailed' });
      throw error;
    }
    canvas.dataset.frames = String(++drawn);
    send({ kind: 'frameDone', spent, now: performance.now() });
  };
  const tick = (now: number) => send({ kind: 'tick', now, fps });
  const wake = () => send({ kind: 'wake', canLoop: canLoop() });
  const onVisibility = () => send(document.hidden ? { kind: 'tabHidden' } : { kind: 'tabShown', canLoop: canLoop() });
  const perform = (effect: LoopEffect) => {
    switch (effect.kind) {
      case 'requestTick':
        raf = requestAnimationFrame(tick);
        break;
      case 'cancelTick':
        cancelAnimationFrame(raf);
        raf = 0;
        break;
      case 'runFrame':
        void run(effect.now, effect.awake);
        break;
      case 'unwatchInput':
        WAKE_EVENTS.forEach((e) => removeEventListener(e, wake, true));
        break;
      case 'disconnect':
        io.disconnect();
        document.removeEventListener('visibilitychange', onVisibility);
        break;
      default:
        assertNever(effect);
    }
  };
  WAKE_EVENTS.forEach((e) => addEventListener(e, wake, { capture: true, passive: true }));
  const io = new IntersectionObserver(([e]) =>
    send(e.isIntersecting ? { kind: 'shown', canLoop: canLoop(), now: performance.now() } : { kind: 'offscreen' }),
  );
  io.observe(canvas);
  document.addEventListener('visibilitychange', onVisibility);
  return {
    redraw: () => send({ kind: 'redraw', now: performance.now() }),
    stop: () => send({ kind: 'stop' }),
  };
}
