import { SPEC } from '../Drivetrain.ts';

export interface GaugeState {
  rpm: number;
  speedKmh: number;
  gear: number;
  running: boolean;
  blown: boolean;
  health: number;
  heat: number;
  clutchTemp: number;
  lugging: boolean;
  limiter: boolean;
  time: number;
  /** Optional rpm range highlighted in green ("shift here"). */
  shiftBand?: [number, number] | null;
}

const W = 330;
const H = 200;
const MAX_RPM = 10000;

/** Tachometer + speedometer + gear indicator + engine condition (drawn on a canvas). */
export class Gauge {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;

  constructor(parent: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'gauge';
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = W * dpr;
    this.canvas.height = H * dpr;
    this.canvas.style.width = `${W}px`;
    this.canvas.style.height = `${H}px`;
    parent.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    this.ctx.scale(dpr, dpr);
  }

  draw(s: GaugeState) {
    const c = this.ctx;
    c.clearRect(0, 0, W, H);

    // panel
    c.fillStyle = 'rgba(12,13,16,0.82)';
    roundRect(c, 0, 0, W, H, 16);
    c.fill();
    c.strokeStyle = 'rgba(255,255,255,0.08)';
    c.lineWidth = 1;
    c.stroke();

    // ---------- tachometer ----------
    const cx = 102;
    const cy = 104;
    const R = 86;
    const a0 = Math.PI * 0.75;
    const sweep = Math.PI * 1.5;
    const ang = (rpm: number) => a0 + (Math.min(rpm, MAX_RPM) / MAX_RPM) * sweep;

    c.beginPath();
    c.arc(cx, cy, R + 6, 0, Math.PI * 2);
    c.fillStyle = '#07080a';
    c.fill();
    c.lineWidth = 3;
    c.strokeStyle = '#3a3d44';
    c.stroke();

    // red zone
    c.beginPath();
    c.arc(cx, cy, R - 6, ang(SPEC.redline), ang(MAX_RPM));
    c.lineWidth = 10;
    c.strokeStyle = '#c4161c';
    c.stroke();
    // caution zone
    c.beginPath();
    c.arc(cx, cy, R - 6, ang(6800), ang(SPEC.redline));
    c.strokeStyle = '#d6a21e';
    c.stroke();
    // low-rpm stall zone
    c.beginPath();
    c.arc(cx, cy, R - 6, ang(0), ang(700));
    c.strokeStyle = '#2b5fa8';
    c.stroke();

    // shift band (coach): bright outer arc, glowing when the needle is inside it
    if (s.shiftBand) {
      const [lo, hi] = s.shiftBand;
      const inBand = s.rpm >= lo && s.rpm <= hi;
      c.beginPath();
      c.arc(cx, cy, R + 2, ang(lo), ang(hi));
      c.lineWidth = 6;
      c.strokeStyle = inBand ? '#5bff9a' : '#2fae5f';
      if (inBand) {
        c.shadowColor = '#5bff9a';
        c.shadowBlur = 14;
      }
      c.stroke();
      c.shadowBlur = 0;
    }

    // ticks + numbers
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (let r = 0; r <= MAX_RPM; r += 250) {
      const a = ang(r);
      const major = r % 1000 === 0;
      const half = r % 500 === 0;
      const len = major ? 13 : half ? 8 : 4;
      c.beginPath();
      c.moveTo(cx + Math.cos(a) * (R - 1), cy + Math.sin(a) * (R - 1));
      c.lineTo(cx + Math.cos(a) * (R - 1 - len), cy + Math.sin(a) * (R - 1 - len));
      c.lineWidth = major ? 2.5 : 1.2;
      c.strokeStyle = r >= SPEC.redline ? '#ff5a5a' : '#e8e8e8';
      c.stroke();
      if (major) {
        c.fillStyle = r >= SPEC.redline ? '#ff6a6a' : '#f0f0f0';
        c.font = 'bold 14px "Segoe UI", system-ui, sans-serif';
        c.fillText(String(r / 1000), cx + Math.cos(a) * (R - 26), cy + Math.sin(a) * (R - 26));
      }
    }
    c.fillStyle = '#8a8f99';
    c.font = '9px "Segoe UI", system-ui, sans-serif';
    c.fillText('x1000 r/min', cx, cy + 30);

    // digital rpm
    c.fillStyle = s.rpm > SPEC.redline ? '#ff4b4b' : '#cfd6e0';
    c.font = 'bold 13px Consolas, "Courier New", monospace';
    c.fillText(`${Math.round(s.rpm / 10) * 10}`.padStart(5, ' '), cx, cy + 48);

    // needle
    const shake = s.limiter || s.lugging ? Math.sin(s.time * 90) * 0.02 : 0;
    const na = ang(s.rpm) + shake;
    c.save();
    c.translate(cx, cy);
    c.rotate(na);
    c.beginPath();
    c.moveTo(-12, -3);
    c.lineTo(R - 8, -1);
    c.lineTo(R - 8, 1);
    c.lineTo(-12, 3);
    c.closePath();
    c.fillStyle = '#ff6a1f';
    c.shadowColor = '#ff6a1f';
    c.shadowBlur = 8;
    c.fill();
    c.restore();
    c.beginPath();
    c.arc(cx, cy, 9, 0, Math.PI * 2);
    c.fillStyle = '#22252b';
    c.fill();
    c.strokeStyle = '#555a63';
    c.lineWidth = 2;
    c.stroke();

    // shift light
    const shiftLight = s.rpm > 7000 && s.running;
    const flash = s.rpm > SPEC.redline ? Math.sin(s.time * 30) > 0 : true;
    c.beginPath();
    c.arc(cx, cy - 34, 6, 0, Math.PI * 2);
    c.fillStyle = shiftLight && flash ? '#ff2a2a' : '#3a1414';
    if (shiftLight && flash) {
      c.shadowColor = '#ff2a2a';
      c.shadowBlur = 14;
    }
    c.fill();
    c.shadowBlur = 0;

    // ---------- right column ----------
    const x0 = 206;
    // gear
    c.fillStyle = '#1a1c21';
    roundRect(c, x0, 12, 52, 64, 8);
    c.fill();
    c.textAlign = 'center';
    c.fillStyle = s.gear === -1 ? '#ff6a6a' : s.gear === 0 ? '#7ee08a' : '#ffffff';
    c.font = 'bold 46px "Segoe UI", system-ui, sans-serif';
    c.fillText(s.gear === -1 ? 'R' : s.gear === 0 ? 'N' : String(s.gear), x0 + 26, 46);
    c.font = '8px "Segoe UI", system-ui, sans-serif';
    c.fillStyle = '#7d828c';
    c.fillText('GEAR', x0 + 26, 70);

    // speed
    c.textAlign = 'right';
    c.fillStyle = '#ffffff';
    c.font = 'bold 34px Consolas, "Courier New", monospace';
    c.fillText(String(Math.round(Math.abs(s.speedKmh))), W - 12, 34);
    c.font = '10px "Segoe UI", system-ui, sans-serif';
    c.fillStyle = '#8a8f99';
    c.fillText('km/h', W - 12, 58);

    // condition bars
    const bars: [string, number, string][] = [
      ['ENG', s.health, s.health > 0.6 ? '#4cc96a' : s.health > 0.3 ? '#e0b72a' : '#e04040'],
      ['TEMP', s.heat, s.heat < 0.5 ? '#4aa3e8' : s.heat < 0.8 ? '#e0b72a' : '#e04040'],
      ['CLUTCH', s.clutchTemp, s.clutchTemp < 0.5 ? '#4aa3e8' : s.clutchTemp < 0.75 ? '#e0b72a' : '#e04040'],
    ];
    let y = 92;
    c.textAlign = 'left';
    for (const [label, v, col] of bars) {
      c.fillStyle = '#8a8f99';
      c.font = '9px "Segoe UI", system-ui, sans-serif';
      c.fillText(label, x0, y);
      c.fillStyle = '#22252b';
      roundRect(c, x0 + 42, y - 5, 72, 9, 3);
      c.fill();
      c.fillStyle = col;
      roundRect(c, x0 + 42, y - 5, Math.max(2, 72 * Math.min(1, v)), 9, 3);
      c.fill();
      y += 18;
    }

    // warning lamps
    const lamps: [string, boolean, string][] = [
      ['STALL', !s.running && !s.blown, '#ffb020'],
      ['LUG', s.lugging, '#ffb020'],
      ['LIMIT', s.limiter, '#ff3030'],
      ['BLOWN', s.blown, '#ff3030'],
    ];
    const lx = x0;
    const ly = 150;
    for (let i = 0; i < lamps.length; i++) {
      const [label, on, col] = lamps[i];
      const bx = lx + (i % 2) * 58;
      const by = ly + Math.floor(i / 2) * 22;
      c.fillStyle = on ? col : '#1d1f24';
      if (on) {
        c.shadowColor = col;
        c.shadowBlur = 10;
      }
      roundRect(c, bx, by, 54, 17, 4);
      c.fill();
      c.shadowBlur = 0;
      c.fillStyle = on ? '#111' : '#4b4f58';
      c.font = 'bold 9px "Segoe UI", system-ui, sans-serif';
      c.textAlign = 'center';
      c.fillText(label, bx + 27, by + 9);
    }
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
