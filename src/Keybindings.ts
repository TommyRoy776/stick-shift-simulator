import userBindings from '../keybindings.json';

/** Keys that are held down (analog-ish controls). */
export const HELD = ['gas', 'brake', 'steerLeft', 'steerRight', 'clutch', 'handbrake'] as const;
/** Keys that trigger once per press. */
export const ACTIONS = [
  'gear1', 'gear2', 'gear3', 'gear4', 'gear5', 'gearR', 'gearN',
  'shiftUp', 'shiftDown', 'ignition', 'camera', 'reset', 'repair', 'mapAction', 'help', 'mute', 'pause',
] as const;

export type Held = (typeof HELD)[number];
export type Action = (typeof ACTIONS)[number];
export type Binding = Held | Action;

const DEFAULTS: Record<Binding, string[]> = {
  gas: ['KeyW', 'ArrowUp'],
  brake: ['KeyS', 'ArrowDown'],
  steerLeft: ['KeyA', 'ArrowLeft'],
  steerRight: ['KeyD', 'ArrowRight'],
  clutch: ['ShiftLeft', 'ShiftRight'],
  handbrake: ['Space'],
  gear1: ['Digit1', 'Numpad1'],
  gear2: ['Digit2', 'Numpad2'],
  gear3: ['Digit3', 'Numpad3'],
  gear4: ['Digit4', 'Numpad4'],
  gear5: ['Digit5', 'Numpad5'],
  gearR: ['KeyR'],
  gearN: ['KeyN', 'Digit0', 'Numpad0'],
  shiftUp: ['KeyE'],
  shiftDown: ['KeyQ'],
  ignition: ['KeyI'],
  camera: ['KeyC'],
  reset: ['Backspace'],
  repair: ['Enter'],
  mapAction: ['KeyT'],
  help: ['KeyH'],
  mute: ['KeyM'],
  pause: ['Escape', 'KeyP'],
};

function load(raw: Record<string, unknown>): Record<Binding, string[]> {
  const out = { ...DEFAULTS };
  for (const [name, value] of Object.entries(raw)) {
    if (name.startsWith('_')) continue;
    if (!(name in DEFAULTS)) {
      console.warn(`[keybindings] unknown action "${name}" ignored`);
      continue;
    }
    const codes = (Array.isArray(value) ? value : [value]).filter((v): v is string => typeof v === 'string' && v !== '');
    if (codes.length === 0) {
      console.warn(`[keybindings] "${name}" has no keys; using default`);
      continue;
    }
    out[name as Binding] = codes;
  }
  // warn about keys bound to more than one thing
  const seen = new Map<string, Binding>();
  for (const [name, codes] of Object.entries(out) as [Binding, string[]][]) {
    for (const c of codes) {
      const prev = seen.get(c);
      if (prev) console.warn(`[keybindings] ${c} is bound to both "${prev}" and "${name}"`);
      else seen.set(c, name);
    }
  }
  return out;
}

export const BINDINGS = load(userBindings as Record<string, unknown>);

/** Human-readable name for a KeyboardEvent.code. */
export function keyName(code: string): string {
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  if (code.startsWith('Numpad')) return `Num ${code.slice(6)}`;
  if (code.startsWith('Arrow')) return { Up: '↑', Down: '↓', Left: '←', Right: '→' }[code.slice(5)] ?? code;
  const names: Record<string, string> = {
    ShiftLeft: 'Shift', ShiftRight: 'R-Shift', ControlLeft: 'Ctrl', ControlRight: 'R-Ctrl',
    AltLeft: 'Alt', AltRight: 'R-Alt', Escape: 'Esc', Backspace: 'Backspace', Space: 'Space',
  };
  return names[code] ?? code;
}

/** Primary key label for a binding, e.g. label('clutch') -> "Shift". */
export function label(b: Binding): string {
  return keyName(BINDINGS[b][0]);
}
