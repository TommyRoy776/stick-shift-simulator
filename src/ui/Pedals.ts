import type { Input, PedalOverride } from '../Input.ts';

/**
 * Clutch / brake / gas pedals (lower-left). They mirror the current pedal
 * positions and can be pressed with the mouse or touch: pressing a pedal
 * floors it; sliding the pointer up while held lets it out gradually
 * (useful for feathering the clutch).
 */
export class Pedals {
  readonly el: HTMLDivElement;
  private pads: { pad: HTMLDivElement; fill: HTMLDivElement; get: () => number }[] = [];

  constructor(parent: HTMLElement, input: Input) {
    this.el = document.createElement('div');
    this.el.className = 'pedals';
    parent.appendChild(this.el);

    const defs: [string, string, PedalOverride, () => number][] = [
      ['clutch', 'CLUTCH', input.touch.clutch, () => input.clutch],
      ['brake', 'BRAKE', input.touch.brake, () => input.brake],
      ['gas', 'GAS', input.touch.throttle, () => input.throttle],
    ];
    for (const [cls, label, override, get] of defs) {
      const wrap = document.createElement('div');
      wrap.className = `pedal-wrap ${cls}`;
      const arm = document.createElement('div');
      arm.className = 'pedal-arm';
      const pad = document.createElement('div');
      pad.className = 'pedal-pad';
      const fill = document.createElement('div');
      fill.className = 'pedal-fill';
      const lab = document.createElement('div');
      lab.className = 'pedal-label';
      lab.textContent = label;
      pad.appendChild(fill);
      wrap.append(arm, pad, lab);
      this.el.appendChild(wrap);
      this.pads.push({ pad, fill, get });

      let startY = 0;
      pad.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        pad.setPointerCapture(e.pointerId);
        startY = e.clientY;
        override.active = true;
        override.value = 1;
      });
      pad.addEventListener('pointermove', (e) => {
        if (!override.active) return;
        const lift = Math.max(0, startY - e.clientY);
        override.value = Math.max(0, Math.min(1, 1 - lift / 110));
      });
      const end = () => {
        override.active = false;
      };
      pad.addEventListener('pointerup', end);
      pad.addEventListener('pointercancel', end);
    }
  }

  update() {
    for (const { pad, fill, get } of this.pads) {
      const v = get();
      pad.style.transform = `perspective(400px) rotateX(${v * 28}deg) translateY(${v * 10}px)`;
      fill.style.height = `${v * 100}%`;
    }
  }
}
