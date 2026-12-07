/**
 * H-pattern stick shifter (lower-right). Drag the knob through the gate with
 * the mouse/touch, or use the keyboard. Engaging a gear asks the game first
 * (needs the clutch); if refused the stick is blocked at the gate and grinds.
 *
 *    1   3   5
 *    |---|---|
 *    2   4   R
 */
const W = 230;
const H = 290;
const COLS = [-1, 0, 1];
const GATE_X = 46; // px between columns
const GATE_Y = 42; // px from neutral to a gear
const ENGAGE_Y = 0.55; // pulled back past this = out of gear
const BLOCK_Y = 0.42;

export function gearAt(col: number, row: number): number {
  if (col === -1) return row < 0 ? 1 : 2;
  if (col === 0) return row < 0 ? 3 : 4;
  return row < 0 ? 5 : -1;
}

export function slotOf(gear: number): { x: number; y: number } {
  switch (gear) {
    case 1: return { x: -1, y: -1 };
    case 2: return { x: -1, y: 1 };
    case 3: return { x: 0, y: -1 };
    case 4: return { x: 0, y: 1 };
    case 5: return { x: 1, y: -1 };
    case -1: return { x: 1, y: 1 };
    default: return { x: 0, y: 0 };
  }
}

export class Shifter {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  /** Knob position in gate units: x in [-1,1], y in [-1,1] (negative = up). */
  private kx = 0;
  private ky = 0;
  private target: { x: number; y: number } | null = null;
  private dragging = false;
  private dragStart = { px: 0, py: 0, x: 0, y: 0 };
  private blocked = false;
  private engaged = 0;
  private shake = 0;
  private lastPx = 0;
  private lastPy = 0;

  /** Called when the stick reaches a gear slot. Return false to refuse (grind). */
  onRequest: (gear: number) => boolean = () => true;
  /** Called when the stick is pulled out of gear into neutral. */
  onNeutral: () => void = () => {};

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'shifter';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = W * dpr;
    this.canvas.height = H * dpr;
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    parent.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.scale(dpr, dpr);

    this.canvas.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      this.canvas.setPointerCapture(e.pointerId);
      this.dragging = true;
      this.target = null;
      this.dragStart = { px: e.clientX, py: e.clientY, x: this.kx, y: this.ky };
      this.lastPx = e.clientX;
      this.lastPy = e.clientY;
      this.canvas.classList.add('grabbing');
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.dragging) return;
      this.lastPx = e.clientX;
      this.lastPy = e.clientY;
      const tx = this.dragStart.x + (e.clientX - this.dragStart.px) / GATE_X;
      const ty = this.dragStart.y + (e.clientY - this.dragStart.py) / GATE_Y;
      this.dragTo(tx, ty);
    });
    const end = () => {
      this.dragging = false;
      this.canvas.classList.remove('grabbing');
      // spring back to the centre of whatever we're in
      if (this.engaged !== 0) this.target = slotOf(this.engaged);
      else this.target = { x: this.kx, y: 0 };
      this.blocked = false;
    };
    this.canvas.addEventListener('pointerup', end);
    this.canvas.addEventListener('pointercancel', end);
  }

  private nearestCol(x: number) {
    let best = COLS[0];
    for (const c of COLS) if (Math.abs(c - x) < Math.abs(best - x)) best = c;
    return best;
  }

  private dragTo(tx: number, ty: number) {
    tx = Math.max(-1, Math.min(1, tx));
    ty = Math.max(-1, Math.min(1, ty));
    const inNeutralRow = Math.abs(this.ky) < 0.14;

    if (inNeutralRow) {
      const col = this.nearestCol(tx);
      if (Math.abs(ty) > 0.14 && Math.abs(tx - col) < 0.3) {
        this.kx = col; // enter a slot
        this.ky = ty;
      } else {
        this.kx = tx;
        this.ky = 0;
      }
    } else {
      // inside a slot: x locked to the column
      if (Math.sign(ty) !== Math.sign(this.ky) && ty !== 0) this.ky = 0;
      else this.ky = ty;
      this.kx = this.nearestCol(this.kx);
    }

    const col = this.nearestCol(this.kx);
    const row = Math.sign(this.ky);
    const depth = Math.abs(this.ky);

    if (this.engaged !== 0) {
      if (depth < ENGAGE_Y) {
        this.engaged = 0;
        this.onNeutral();
      }
      return;
    }
    if (this.blocked) {
      if (depth < BLOCK_Y - 0.15) this.blocked = false;
      else this.ky = row * Math.min(depth, BLOCK_Y);
      return;
    }
    if (depth >= BLOCK_Y && row !== 0) {
      const gear = gearAt(col, row);
      if (this.onRequest(gear)) {
        // the stick clicks fully into the slot; re-base the drag so it stays there
        this.engaged = gear;
        this.ky = row;
        this.dragStart = { px: this.lastPx, py: this.lastPy, x: this.kx, y: this.ky };
      } else {
        this.blocked = true;
        this.shake = 0.35;
        this.ky = row * BLOCK_Y;
      }
    }
  }

  /** Move the stick to match a gear chosen elsewhere (keyboard, reset). */
  sync(gear: number) {
    if (gear === this.engaged) return;
    this.engaged = gear;
    if (!this.dragging) this.target = slotOf(gear);
  }

  /** Show a refused shift (from the keyboard). */
  refuse(gear: number) {
    const s = slotOf(gear);
    this.shake = 0.35;
    if (!this.dragging && this.engaged === 0) {
      this.kx = s.x;
      this.ky = s.y * BLOCK_Y;
      this.target = { x: s.x, y: 0 };
    }
  }

  update(dt: number) {
    if (this.target && !this.dragging) {
      // move along the gate: first to the neutral row, across, then into the slot
      const t = this.target;
      const speed = 9 * dt;
      if (Math.abs(this.kx - t.x) > 0.01 && Math.abs(this.ky) > 0.01) {
        this.ky += Math.sign(-this.ky) * Math.min(speed, Math.abs(this.ky));
      } else if (Math.abs(this.kx - t.x) > 0.01) {
        this.kx += Math.sign(t.x - this.kx) * Math.min(speed, Math.abs(t.x - this.kx));
      } else {
        this.kx = t.x;
        this.ky += Math.sign(t.y - this.ky) * Math.min(speed, Math.abs(t.y - this.ky));
        if (Math.abs(this.ky - t.y) < 0.001) this.target = null;
      }
    }
    this.shake = Math.max(0, this.shake - dt);
    this.draw();
  }

  private draw() {
    const c = this.ctx;
    c.clearRect(0, 0, W, H);
    const cx = W / 2;
    const gy = 210; // gate centre

    // ---- base / boot ----
    const grad = c.createLinearGradient(20, 150, W - 20, H - 10);
    grad.addColorStop(0, '#3c3e43');
    grad.addColorStop(0.6, '#2a2b2f');
    grad.addColorStop(1, '#6a6c70');
    c.fillStyle = grad;
    roundRect(c, 18, 140, W - 36, H - 150, 22);
    c.fill();
    c.fillStyle = 'rgba(0,0,0,0.25)';
    roundRect(c, 30, 152, W - 60, H - 174, 16);
    c.fill();

    // ---- H gate slot ----
    c.strokeStyle = '#111214';
    c.lineCap = 'round';
    c.lineWidth = 18;
    c.beginPath();
    c.moveTo(cx - GATE_X, gy);
    c.lineTo(cx + GATE_X, gy);
    for (const col of COLS) {
      c.moveTo(cx + col * GATE_X, gy - GATE_Y);
      c.lineTo(cx + col * GATE_X, gy + GATE_Y);
    }
    c.stroke();
    c.lineWidth = 12;
    c.strokeStyle = '#050506';
    c.stroke();

    // gear labels next to the slots
    c.fillStyle = '#9a9ea6';
    c.font = 'bold 12px "Segoe UI", system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const col of COLS) {
      for (const row of [-1, 1]) {
        const g = gearAt(col, row);
        const active = g === this.engaged;
        c.fillStyle = active ? '#ff3b3b' : '#8a8e96';
        c.fillText(g === -1 ? 'R' : String(g), cx + col * GATE_X + 17, gy + row * (GATE_Y + 2));
      }
    }

    // ---- stick + knob ----
    const shakeX = this.shake > 0 ? Math.sin(this.shake * 120) * 3 * (this.shake / 0.35) : 0;
    const bx = cx + this.kx * GATE_X + shakeX;
    const by = gy + this.ky * GATE_Y;
    const kx = cx + this.kx * GATE_X * 0.55 + shakeX;
    const ky = 78 + this.ky * GATE_Y * 0.45;

    // boot around the stick
    c.fillStyle = '#1b1c1f';
    c.beginPath();
    c.ellipse(bx, by, 13, 9, 0, 0, Math.PI * 2);
    c.fill();
    // shaft
    const sg = c.createLinearGradient(bx - 8, 0, bx + 8, 0);
    sg.addColorStop(0, '#9da1a8');
    sg.addColorStop(0.5, '#e2e4e8');
    sg.addColorStop(1, '#8a8e95');
    c.strokeStyle = sg;
    c.lineWidth = 13;
    c.lineCap = 'round';
    c.beginPath();
    c.moveTo(bx, by);
    c.lineTo(kx, ky + 30);
    c.stroke();

    // knob
    const R = 46;
    c.save();
    c.shadowColor = 'rgba(0,0,0,0.6)';
    c.shadowBlur = 14;
    c.shadowOffsetY = 5;
    c.beginPath();
    c.arc(kx, ky, R + 6, 0, Math.PI * 2);
    c.fillStyle = '#6d7076';
    c.fill();
    c.restore();
    c.beginPath();
    c.arc(kx, ky, R, 0, Math.PI * 2);
    c.fillStyle = '#e0141c';
    c.fill();
    c.beginPath();
    c.arc(kx, ky, R - 5, 0, Math.PI * 2);
    const kg = c.createRadialGradient(kx - 12, ky - 14, 4, kx, ky, R);
    kg.addColorStop(0, '#2d2f35');
    kg.addColorStop(1, '#0c0d0f');
    c.fillStyle = kg;
    c.fill();

    // pattern on the knob
    c.strokeStyle = '#f2f2f2';
    c.fillStyle = '#f2f2f2';
    c.lineWidth = 2;
    const pw = 15;
    const ph = 9;
    c.beginPath();
    c.moveTo(kx - pw, ky);
    c.lineTo(kx + pw, ky);
    for (const col of COLS) {
      c.moveTo(kx + col * pw, ky - ph);
      c.lineTo(kx + col * pw, ky + ph);
    }
    c.stroke();
    c.font = 'bold 13px "Segoe UI", system-ui, sans-serif';
    for (const col of COLS) {
      for (const row of [-1, 1]) {
        const g = gearAt(col, row);
        c.fillStyle = g === this.engaged ? '#ff4040' : '#f2f2f2';
        c.fillText(g === -1 ? 'R' : String(g), kx + col * pw, ky + row * (ph + 9));
      }
    }
    // gloss
    c.beginPath();
    c.ellipse(kx - 14, ky - 22, 16, 7, -0.5, 0, Math.PI * 2);
    c.fillStyle = 'rgba(255,255,255,0.08)';
    c.fill();
  }
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
