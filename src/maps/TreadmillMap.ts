import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { SPEC } from '../Drivetrain.ts';
import { CAR } from '../VehiclePhysics.ts';
import {
  makeGround, makeMountains, makePanel, makeTree, mulberry32, paintLine,
  type GameMap, type MapContext, type Pose,
} from './GameMap.ts';

/**
 * An endless straight. The scenery repeats every PERIOD metres and the car is
 * silently moved back by PERIOD whenever it passes the end of a tile, so the
 * road never ends.
 */
const PERIOD = 400;
const ROAD_HALF = 7;
const RAIL_X = 9.5;
const TILES = [-1, 0, 1, 2, 3];

type Mode = 'performance' | 'economy';
const BANDS: Record<Mode, [number, number]> = {
  performance: [6200, 7400],
  economy: [2400, 3200],
};

interface ShiftRecord {
  from: number;
  to: number;
  grade: string;
  cls: 'good' | 'ok' | 'bad';
  detail: string;
  score: number;
}

const gearName = (g: number) => (g === -1 ? 'R' : g === 0 ? 'N' : String(g));

/** km/h at a given rpm in a given gear. */
function speedAt(rpm: number, gear: number) {
  const ratio = SPEC.ratios[gear] * SPEC.finalDrive;
  return ((rpm * 2 * Math.PI) / 60 / ratio) * CAR.wheelRadius * 3.6;
}

export class TreadmillMap implements GameMap {
  readonly id = 'treadmill' as const;
  readonly fog: [number, number] = [200, 1000];
  readonly group = new THREE.Group();
  readonly mapActionLabel = 'Toggle coach mode (performance / economy)';

  private mode: Mode = 'performance';
  private distance = 0;
  private topSpeed = 0;
  private lastZ = 0;

  // shift coach state
  private clutchWasIn = false;
  private press: { rpm: number; gear: number; time: number; limiter: boolean } | null = null;
  private pendingShift: { from: number; to: number } | null = null;
  private hitLimiter = false;
  private log: ShiftRecord[] = [];

  // 0-100
  private launchArmed = true;
  private launchStart = -1;
  private lastLaunch = 0;
  private bestLaunch = Infinity;

  private panel: HTMLDivElement;
  private panelTimer = 0;

  constructor(world: RAPIER.World, hud: HTMLElement) {
    this.group.add(makeGround(world, RAPIER, 0, PERIOD / 2, 1400, 3200));
    for (const k of TILES) this.group.add(this.buildTile(k * PERIOD));
    const m = makeMountains(0, PERIOD, 900, 11);
    this.group.add(m);

    // guard rails (physics) the full length the car can reach
    for (const s of [1, -1]) {
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(0.15, 0.6, PERIOD * 2).setTranslation(s * RAIL_X, 0.6, PERIOD / 2).setFriction(0.2),
      );
    }

    this.panel = makePanel(hud, 'coach');
  }

  private buildTile(z0: number): THREE.Group {
    const g = new THREE.Group();
    const asphalt = new THREE.Mesh(
      new THREE.PlaneGeometry(ROAD_HALF * 2, PERIOD),
      new THREE.MeshStandardMaterial({ color: 0x3d3f44, roughness: 0.92 }),
    );
    asphalt.rotation.x = -Math.PI / 2;
    asphalt.position.set(0, 0.02, z0 + PERIOD / 2);
    asphalt.receiveShadow = true;
    g.add(asphalt);

    const white = new THREE.MeshBasicMaterial({ color: 0xeeeeea });
    const yellow = new THREE.MeshBasicMaterial({ color: 0xf0d040 });
    // solid edge lines
    for (const s of [1, -1]) g.add(paintLine(s * (ROAD_HALF - 0.4), z0, s * (ROAD_HALF - 0.4), z0 + PERIOD, 0.18, white, 0.03));
    // dashed lane lines (period divides PERIOD exactly so tiles join seamlessly)
    for (let z = 0; z < PERIOD; z += 10) {
      for (const x of [-2.2, 2.2]) g.add(paintLine(x, z0 + z, x, z0 + z + 4, 0.14, white, 0.03));
    }
    // distance ticks every 50 m on the left edge, in yellow
    for (let z = 0; z < PERIOD; z += 50) g.add(paintLine(ROAD_HALF - 1.2, z0 + z, ROAD_HALF - 0.6, z0 + z, 0.5, yellow, 0.03));

    // red/white rumble strips
    const red = new THREE.MeshStandardMaterial({ color: 0xd42a2a, roughness: 0.7 });
    const wht = new THREE.MeshStandardMaterial({ color: 0xf2f2f2, roughness: 0.7 });
    const stripGeo = new THREE.PlaneGeometry(0.9, 2);
    for (let z = 0; z < PERIOD; z += 2) {
      for (const s of [1, -1]) {
        const m = new THREE.Mesh(stripGeo, (z / 2) % 2 ? red : wht);
        m.rotation.x = -Math.PI / 2;
        m.position.set(s * (ROAD_HALF + 0.45), 0.035, z0 + z + 1);
        m.receiveShadow = true;
        g.add(m);
      }
    }

    // guard rail: posts + rail
    const railMat = new THREE.MeshStandardMaterial({ color: 0xb8bcc2, metalness: 0.6, roughness: 0.4, flatShading: true });
    const postGeo = new THREE.BoxGeometry(0.12, 0.8, 0.12);
    for (const s of [1, -1]) {
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.32, PERIOD), railMat);
      rail.position.set(s * RAIL_X, 0.65, z0 + PERIOD / 2);
      rail.castShadow = true;
      g.add(rail);
      for (let z = 0; z < PERIOD; z += 4) {
        const p = new THREE.Mesh(postGeo, railMat);
        p.position.set(s * (RAIL_X + 0.1), 0.4, z0 + z);
        g.add(p);
      }
    }

    // trees (same seed every tile so the pattern repeats)
    const rnd = mulberry32(99);
    for (let i = 0; i < 70; i++) {
      const side = rnd() < 0.5 ? -1 : 1;
      const x = side * (RAIL_X + 6 + rnd() * 70);
      const z = rnd() * PERIOD;
      const tree = makeTree(rnd, 0.7 + rnd() * 0.8);
      tree.position.set(x, 0, z0 + z);
      g.add(tree);
    }

    // billboards with coaching tips
    g.add(this.billboard('SHIFT IN THE GREEN', 'watch the band on your rev counter', -1, z0 + 120));
    g.add(this.billboard('BLIP TO DOWNSHIFT', 'match revs before the clutch bites', 1, z0 + 320));
    return g;
  }

  private billboard(title: string, sub: string, side: number, z: number): THREE.Group {
    const cv = document.createElement('canvas');
    cv.width = 512;
    cv.height = 160;
    const c = cv.getContext('2d')!;
    c.fillStyle = '#16181d';
    c.fillRect(0, 0, 512, 160);
    c.fillStyle = '#e0141c';
    c.fillRect(0, 0, 512, 14);
    c.fillStyle = '#fff';
    c.font = 'bold italic 54px "Segoe UI", sans-serif';
    c.textAlign = 'center';
    c.fillText(title, 256, 86);
    c.fillStyle = '#9fd6a8';
    c.font = '28px "Segoe UI", sans-serif';
    c.fillText(sub, 256, 132);
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const g = new THREE.Group();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(12, 3.75), new THREE.MeshBasicMaterial({ map: tex }));
    board.position.y = 5.5;
    board.rotation.y = Math.PI; // face oncoming traffic (towards -z)
    g.add(board);
    const back = new THREE.Mesh(new THREE.BoxGeometry(12.2, 3.9, 0.15), new THREE.MeshStandardMaterial({ color: 0x2a2c31 }));
    back.position.set(0, 5.5, 0.1);
    g.add(back);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x55585e });
    for (const x of [-4, 4]) {
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.3, 4, 0.3), legMat);
      leg.position.set(x, 2, 0.1);
      leg.castShadow = true;
      g.add(leg);
    }
    g.position.set(side * (RAIL_X + 9), 0, z);
    g.rotation.y = -side * 0.35;
    return g;
  }

  spawn(): Pose {
    return { pos: new THREE.Vector3(-3.5, 0.75, 20), yaw: 0 };
  }

  resetPose(carPos: THREE.Vector3): Pose {
    return { pos: new THREE.Vector3(-3.5, 0.75, carPos.z), yaw: 0 };
  }

  isOffRoad(pos: THREE.Vector3): boolean {
    return Math.abs(pos.x) > ROAD_HALF + 0.9;
  }

  shiftBand(): [number, number] | null {
    return BANDS[this.mode];
  }

  mapAction(ctx: MapContext) {
    this.mode = this.mode === 'performance' ? 'economy' : 'performance';
    const [lo, hi] = BANDS[this.mode];
    ctx.message(`Coach: ${this.mode.toUpperCase()} — upshift at ${lo}–${hi} rpm`, 2.5, 'ok');
  }

  step(ctx: MapContext): THREE.Vector3 | null {
    const body = ctx.car.body;
    const t = body.translation();
    const d = ctx.car.drivetrain;
    const speed = ctx.car.forwardSpeed;

    // ----- distance / top speed / 0-100 -----
    const dz = t.z - this.lastZ;
    if (dz > 0 && dz < 5) this.distance += dz; // ignore resets / teleports
    this.lastZ = t.z;
    this.topSpeed = Math.max(this.topSpeed, speed * 3.6);
    if (Math.abs(speed) < 0.3) {
      this.launchArmed = true;
      this.launchStart = -1;
    } else if (this.launchArmed && speed > 0.3 && this.launchStart < 0) {
      this.launchStart = ctx.time;
    }
    if (this.launchStart >= 0 && speed * 3.6 >= 100 && ctx.time - this.launchStart > 1) {
      this.lastLaunch = ctx.time - this.launchStart;
      this.launchStart = -1;
      this.launchArmed = false;
      if (this.lastLaunch < this.bestLaunch) {
        this.bestLaunch = this.lastLaunch;
        ctx.message(`0–100 km/h: ${this.lastLaunch.toFixed(2)} s — new best!`, 3, 'ok');
      } else ctx.message(`0–100 km/h: ${this.lastLaunch.toFixed(2)} s`, 2.5);
    }

    // ----- shift coach -----
    if (d.limiterCut) this.hitLimiter = true;
    const clutchIn = ctx.input.clutch > 0.6;
    const clutchOut = ctx.input.clutch < 0.45;
    if (clutchIn && !this.clutchWasIn) {
      this.press = d.gear > 0 && d.running ? { rpm: d.rpm, gear: d.gear, time: ctx.time, limiter: this.hitLimiter } : null;
      this.pendingShift = null;
    }
    if (clutchIn && this.press && d.gear > 0 && d.gear !== this.press.gear) {
      this.pendingShift = { from: this.press.gear, to: d.gear };
    }
    if (clutchOut && this.clutchWasIn) {
      if (this.press && this.pendingShift && d.gear === this.pendingShift.to && d.running) {
        this.grade(ctx);
      }
      this.press = null;
      this.pendingShift = null;
      this.hitLimiter = false;
    }
    if (clutchIn) this.clutchWasIn = true;
    else if (clutchOut) this.clutchWasIn = false;

    // ----- endless road: move the car back one tile when it leaves this one -----
    let shift = 0;
    if (t.z > PERIOD) shift = -PERIOD;
    else if (t.z < 0) shift = PERIOD;
    if (shift !== 0) {
      body.setTranslation({ x: t.x, y: t.y, z: t.z + shift }, true);
      this.lastZ += shift;
      return new THREE.Vector3(0, 0, shift);
    }
    return null;
  }

  private grade(ctx: MapContext) {
    const d = ctx.car.drivetrain;
    const press = this.press!;
    const { from, to } = this.pendingShift!;
    const slip = d.rpm - d.transRpm(ctx.car.wheelOmega);
    const absSlip = Math.abs(slip);
    const dur = ctx.time - press.time;
    const [lo, hi] = BANDS[this.mode];
    let rec: ShiftRecord;

    if (to > from) {
      // upshift: judged on when you shifted, plus how smooth the engagement was
      let timing: number;
      let grade: string;
      let cls: ShiftRecord['cls'];
      if (press.limiter || press.rpm > hi + 250) {
        grade = 'LATE';
        cls = 'bad';
        timing = 40;
      } else if (press.rpm >= lo && press.rpm <= hi + 250) {
        grade = 'PERFECT';
        cls = 'good';
        timing = 100;
      } else if (press.rpm >= lo - 700) {
        grade = 'GOOD';
        cls = 'ok';
        timing = 75;
      } else {
        grade = 'EARLY';
        cls = 'bad';
        timing = 40;
      }
      const smooth = absSlip < 500 ? 100 : absSlip < 1200 ? 70 : 40;
      const speedBonus = dur < 0.7 ? 100 : dur < 1.2 ? 80 : 60;
      const score = Math.round(timing * 0.6 + smooth * 0.25 + speedBonus * 0.15);
      rec = {
        from, to, grade, cls, score,
        detail: `${Math.round(press.rpm)} rpm · ${dur.toFixed(2)} s${absSlip > 1200 ? ' · jerky' : ''}`,
      };
    } else {
      // downshift: judged on rev matching when the clutch comes back
      let grade: string;
      let cls: ShiftRecord['cls'];
      let score: number;
      if (absSlip < 400) {
        grade = 'REV-MATCHED';
        cls = 'good';
        score = 100;
      } else if (absSlip < 1000) {
        grade = 'OK';
        cls = 'ok';
        score = 70;
      } else {
        grade = slip < 0 ? 'NO BLIP' : 'OVER-REVVED';
        cls = 'bad';
        score = 35;
      }
      rec = { from, to, grade, cls, score, detail: `${slip > 0 ? '+' : ''}${Math.round(slip)} rpm mismatch` };
    }
    this.log.unshift(rec);
    this.log.length = Math.min(this.log.length, 6);
    ctx.message(`${gearName(from)}→${gearName(to)}  ${rec.grade}`, 1.4, rec.cls === 'good' ? 'ok' : rec.cls === 'bad' ? 'warn' : '');
  }

  update(dt: number, ctx: MapContext) {
    this.panelTimer -= dt;
    if (this.panelTimer > 0) return;
    this.panelTimer = 0.1;
    const [lo, hi] = BANDS[this.mode];
    const g = ctx.car.drivetrain.gear;
    const avg = this.log.length ? Math.round(this.log.reduce((a, r) => a + r.score, 0) / this.log.length) : 0;
    const nextTip =
      g >= 1 && g <= 4
        ? `Shift ${g}→${g + 1} at <b>${Math.round(speedAt(lo, g))}–${Math.round(speedAt(hi, g))}</b> km/h`
        : g === 5
          ? 'Top gear — enjoy the cruise'
          : 'Select 1st to begin';
    const launch = this.launchStart >= 0 ? (ctx.time - this.launchStart).toFixed(2) : this.lastLaunch ? this.lastLaunch.toFixed(2) : '–';
    this.panel.innerHTML = `
      <div class="coach-head">SHIFT COACH <span class="mode ${this.mode}">${this.mode}</span></div>
      <div class="coach-band">Upshift band <b>${lo}–${hi}</b> rpm</div>
      <div class="coach-tip">${nextTip}</div>
      <div class="coach-stats">
        <div><span>DISTANCE</span><b>${(this.distance / 1000).toFixed(2)} km</b></div>
        <div><span>TOP</span><b>${Math.round(this.topSpeed)} km/h</b></div>
        <div><span>0–100</span><b>${launch}${launch !== '–' ? ' s' : ''}</b></div>
        <div><span>BEST</span><b>${isFinite(this.bestLaunch) ? this.bestLaunch.toFixed(2) + ' s' : '–'}</b></div>
      </div>
      <div class="coach-log">
        ${this.log.length ? '' : '<div class="empty">Your shifts will be graded here</div>'}
        ${this.log
          .map(
            (r) => `<div class="row"><span class="gears">${gearName(r.from)}→${gearName(r.to)}</span><span class="grade ${r.cls}">${r.grade}</span><span class="detail">${r.detail}</span></div>`,
          )
          .join('')}
      </div>
      ${this.log.length ? `<div class="coach-score">Shift score <b>${avg}</b>/100</div>` : ''}
    `;
  }
}
