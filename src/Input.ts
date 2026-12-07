/**
 * Keyboard + on-screen controls. Pedals move toward their target at a finite
 * rate so that releasing the clutch key lets the pedal up smoothly through the bite point.
 */
import { ACTIONS, BINDINGS, HELD, type Action, type Held } from './Keybindings.ts';

export type { Action };

/** KeyboardEvent.code -> one-shot action */
const ACTION_KEYS = new Map<string, Action>();
for (const a of ACTIONS) for (const code of BINDINGS[a]) ACTION_KEYS.set(code, a);
/** Every key used by a held control (so the browser doesn't scroll/etc. on them). */
const HELD_KEYS = new Set(HELD.flatMap((h) => BINDINGS[h]));

export interface PedalOverride {
  active: boolean;
  value: number;
}

function approach(cur: number, target: number, up: number, down: number, dt: number) {
  if (target > cur) return Math.min(target, cur + up * dt);
  return Math.max(target, cur - down * dt);
}

export class Input {
  throttle = 0;
  brake = 0;
  clutch = 0;
  steer = 0;
  handbrake = false;
  /** Pointer-driven pedals from the on-screen UI take priority when active. */
  readonly touch = {
    throttle: { active: false, value: 0 } as PedalOverride,
    brake: { active: false, value: 0 } as PedalOverride,
    clutch: { active: false, value: 0 } as PedalOverride,
  };
  private keys = new Set<string>();
  private queue: Action[] = [];

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Tab') return;
      const a = ACTION_KEYS.get(e.code);
      if (a && !e.repeat) this.queue.push(a);
      if (a || HELD_KEYS.has(e.code)) e.preventDefault();
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
  }

  private down(control: Held) {
    return BINDINGS[control].some((c) => this.keys.has(c));
  }

  /** Pending one-shot actions since last call. */
  drainActions(): Action[] {
    const q = this.queue;
    this.queue = [];
    return q;
  }

  update(dt: number) {
    const gasKey = this.down('gas');
    const brakeKey = this.down('brake');
    const clutchKey = this.down('clutch');

    this.throttle = this.touch.throttle.active
      ? this.touch.throttle.value
      : approach(this.throttle, gasKey ? 1 : 0, 3.5, 6, dt);
    this.brake = this.touch.brake.active ? this.touch.brake.value : approach(this.brake, brakeKey ? 1 : 0, 4, 6, dt);
    // clutch goes down fast, comes up at a rate that makes the bite point catchable
    this.clutch = this.touch.clutch.active
      ? this.touch.clutch.value
      : approach(this.clutch, clutchKey ? 1 : 0, 7, 1.5, dt);

    const left = this.down('steerLeft');
    const right = this.down('steerRight');
    const target = (left ? 1 : 0) - (right ? 1 : 0);
    const rate = target === 0 ? 4 : Math.sign(target) !== Math.sign(this.steer) ? 5 : 2.4;
    this.steer = approach(this.steer, target, rate, rate, dt);
    this.handbrake = this.down('handbrake');
  }
}
