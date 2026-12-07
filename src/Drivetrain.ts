/**
 * Engine + clutch + 5-speed gearbox simulation (loosely modelled on a 1.6L
 * twin-cam rear-wheel-drive coupe). Pure logic: no rendering, no physics engine.
 *
 * Gear encoding: -1 = reverse, 0 = neutral, 1..5 = forward gears.
 */

export type DrivetrainEvent =
  | 'start'
  | 'stall'
  | 'blown'
  | 'grind'
  | 'reverse-block'
  | 'crank'
  | 'no-start'
  | 'clutch-required'
  | 'bump-start';

export const SPEC = {
  idleRpm: 900,
  redline: 7600,
  limiterRpm: 7900,
  stallRpm: 380,
  damageRpm: 8300,
  destroyRpm: 9800,
  inertia: 0.16, // kg·m² (engine + flywheel)
  finalDrive: 4.3,
  efficiency: 0.9,
  clutchMaxTorque: 320, // Nm when fully engaged
  clutchSlipWidth: 250, // rpm over which the clutch goes from stuck to full slip
  crankTime: 0.75,
  ratios: { [-1]: -3.484, 0: 0, 1: 3.587, 2: 2.022, 3: 1.384, 4: 1.0, 5: 0.861 } as Record<number, number>,
};

// rpm -> Nm at full throttle
const TORQUE_CURVE: [number, number][] = [
  [0, 60],
  [800, 92],
  [2000, 118],
  [3500, 132],
  [4800, 143],
  [5800, 149],
  [6800, 142],
  [7600, 128],
  [8500, 100],
  [10000, 60],
];

export function torqueAt(rpm: number): number {
  if (rpm <= TORQUE_CURVE[0][0]) return TORQUE_CURVE[0][1];
  for (let i = 1; i < TORQUE_CURVE.length; i++) {
    const [r1, t1] = TORQUE_CURVE[i];
    if (rpm <= r1) {
      const [r0, t0] = TORQUE_CURVE[i - 1];
      return t0 + ((rpm - r0) / (r1 - r0)) * (t1 - t0);
    }
  }
  return TORQUE_CURVE[TORQUE_CURVE.length - 1][1];
}

const RPM_TO_RAD = (2 * Math.PI) / 60;
const RAD_TO_RPM = 60 / (2 * Math.PI);

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v;
}
function smoothstep(e0: number, e1: number, x: number) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Clutch pedal (0 = released, 1 = floored) -> engagement 0..1 with a realistic bite zone. */
export function clutchEngagement(pedal: number): number {
  return smoothstep(0.22, 0.78, 1 - pedal);
}

export class Drivetrain {
  rpm = 0;
  running = false;
  blown = false;
  gear = 0;
  /** Engine health 1 = new, 0 = destroyed. */
  health = 1;
  /** Over-rev heat 0..1 (rises while above redline). */
  heat = 0;
  /** Clutch temperature 0..1 (rises while slipping under load). */
  clutchTemp = 0;
  /** Torque currently going through the clutch (Nm, engine side). */
  clutchTorque = 0;
  /** Effective throttle after idle control / limiter. */
  effThrottle = 0;
  limiterCut = false;
  lugging = false;
  slipping = false;
  cranking = 0;
  events: DrivetrainEvent[] = [];

  reset() {
    this.rpm = 0;
    this.running = false;
    this.blown = false;
    this.gear = 0;
    this.health = 1;
    this.heat = 0;
    this.clutchTemp = 0;
    this.clutchTorque = 0;
    this.cranking = 0;
    this.limiterCut = false;
  }

  ratio(gear = this.gear): number {
    return SPEC.ratios[gear] * SPEC.finalDrive;
  }

  /** Engine rpm the gearbox input shaft would have for a given driven-wheel angular speed. */
  transRpm(wheelOmega: number, gear = this.gear): number {
    return wheelOmega * this.ratio(gear) * RAD_TO_RPM;
  }

  /**
   * Try to put the gearbox into `target`.
   * Leaving a gear is always possible, but engaging one needs the clutch pedal down.
   */
  tryShift(target: number, clutchPedal: number, forwardSpeed: number): boolean {
    if (target === this.gear) return true;
    if (target === 0) {
      this.gear = 0;
      return true;
    }
    if (clutchPedal < 0.72) {
      this.events.push('grind');
      return false;
    }
    if (target === -1 && forwardSpeed > 1.2) {
      this.events.push('reverse-block');
      return false;
    }
    if (target > 0 && forwardSpeed < -1.5) {
      this.events.push('grind');
      return false;
    }
    this.gear = target;
    return true;
  }

  /** Turn the key. Needs clutch in or neutral (unless bump starting while rolling in gear). */
  ignition(clutchPedal: number) {
    if (this.blown) {
      this.events.push('no-start');
      return;
    }
    if (this.running || this.cranking > 0) return;
    const engaged = this.gear !== 0 && clutchEngagement(clutchPedal) > 0.05;
    if (engaged) {
      if (this.rpm > 600) {
        // rolling in gear: bump start
        this.running = true;
        this.events.push('bump-start');
        return;
      }
      this.events.push('clutch-required');
      return;
    }
    this.cranking = SPEC.crankTime;
    this.events.push('crank');
  }

  /**
   * Advance the simulation.
   * @param wheelOmega angular speed of the driven wheels (rad/s, positive = rolling forward)
   * @returns torque delivered to the driven axle (Nm, positive pushes the car forward)
   */
  update(dt: number, throttle: number, clutchPedal: number, wheelOmega: number): number {
    const ratio = this.ratio();
    const transRpm = this.transRpm(wheelOmega);
    const engage = this.gear !== 0 ? clutchEngagement(clutchPedal) : 0;

    // ----- engine torque -----
    let te: number;
    const friction = 12 + 0.0045 * this.rpm;
    if (this.cranking > 0) {
      this.cranking -= dt;
      // starter motor spins the engine
      te = (260 - this.rpm) * 0.4;
      if (this.cranking <= 0) {
        this.cranking = 0;
        this.running = true;
        this.rpm = Math.max(this.rpm, 1150);
        this.events.push('start');
      }
      this.effThrottle = 0;
    } else if (this.running) {
      let thr = throttle;
      // idle air control keeps the engine alive at idle
      if (this.rpm < SPEC.idleRpm + 150) {
        const idleThr = clamp((SPEC.idleRpm + 150 - this.rpm) / 450, 0, 1) * 0.5;
        thr = Math.max(thr, idleThr);
      }
      // rev limiter (fuel cut with hysteresis)
      if (this.rpm > SPEC.limiterRpm) this.limiterCut = true;
      else if (this.rpm < SPEC.limiterRpm - 220) this.limiterCut = false;
      if (this.limiterCut) thr = 0;
      this.effThrottle = thr;
      const healthFactor = 0.45 + 0.55 * this.health;
      te = torqueAt(this.rpm) * thr * healthFactor - friction;
    } else {
      // dead engine: compression + friction only
      te = this.rpm > 1 ? -(friction + 22) : 0;
      this.effThrottle = 0;
    }

    // ----- clutch -----
    let tc = 0;
    if (engage > 0) {
      const burnPenalty = this.clutchTemp > 0.7 ? (this.clutchTemp - 0.7) * 1.6 : 0;
      const cap = engage * SPEC.clutchMaxTorque * (1 - burnPenalty);
      const slip = this.rpm - transRpm;
      tc = cap * Math.tanh(slip / SPEC.clutchSlipWidth);
      // heat from slipping (power dissipated in the friction plate)
      const power = Math.abs(tc * slip * RPM_TO_RAD);
      this.clutchTemp += (power / 650000) * dt;
      this.slipping = Math.abs(slip) > 300 && engage < 0.98;
    } else {
      this.slipping = false;
    }
    this.clutchTemp = Math.max(0, this.clutchTemp - 0.035 * dt);
    this.clutchTemp = Math.min(this.clutchTemp, 1);
    this.clutchTorque = tc;

    // ----- integrate engine speed -----
    this.rpm += ((te - tc) / SPEC.inertia) * dt * RAD_TO_RPM;
    if (this.rpm < 0) this.rpm = 0;

    if (this.running && this.cranking === 0 && this.rpm < SPEC.stallRpm) {
      this.running = false;
      this.events.push('stall');
    }

    // ----- conditions -----
    this.lugging = this.running && this.gear > 0 && engage > 0.9 && this.rpm < 1400 && throttle > 0.5;

    if (this.rpm > SPEC.redline) {
      this.heat += dt * 0.075 * (1 + (this.rpm - SPEC.redline) / 600);
    } else {
      this.heat -= dt * 0.04;
    }
    this.heat = clamp(this.heat, 0, 1);

    if (!this.blown) {
      if (this.rpm > SPEC.damageRpm) {
        this.health -= dt * ((this.rpm - SPEC.damageRpm) / 1500) * 1.6;
      }
      if (this.heat >= 1) this.health -= dt * 0.22;
      if (this.rpm > SPEC.destroyRpm) this.health = 0;
      if (this.health <= 0) {
        this.health = 0;
        this.blown = true;
        this.running = false;
        this.events.push('blown');
      }
    }

    return tc * ratio * SPEC.efficiency;
  }

  drainEvents(): DrivetrainEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }
}
