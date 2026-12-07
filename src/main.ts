import './style.css';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { VehiclePhysics, CAR } from './VehiclePhysics.ts';
import { CarModel } from './CarModel.ts';
import { Input, type Action } from './Input.ts';
import { GameAudio } from './Audio.ts';
import { Pedals } from './ui/Pedals.ts';
import { Gauge } from './ui/Gauge.ts';
import { Shifter } from './ui/Shifter.ts';
import { Smoke } from './Smoke.ts';
import { SPEC } from './Drivetrain.ts';
import { BINDINGS, keyName, label as key, type Binding } from './Keybindings.ts';
import { MAPS, mapInfo, type GameMap, type MapContext, type MapId, type Pose } from './maps/GameMap.ts';
import { CircuitMap } from './maps/CircuitMap.ts';
import { TreadmillMap } from './maps/TreadmillMap.ts';
import { ParkingMap } from './maps/ParkingMap.ts';
import { requireDisclaimer, disclaimerOpen } from './Disclaimer.ts';

const PHYSICS_DT = 1 / 60;
type CameraMode = 'chase' | 'cockpit' | 'top';
const CAMERA_LABEL: Record<CameraMode, string> = { chase: '🎥 Chase', cockpit: '👁 Cockpit', top: '🛰 Top-down' };

function $(id: string) {
  return document.getElementById(id)!;
}

function createMap(id: MapId, world: RAPIER.World, hud: HTMLElement): GameMap {
  switch (id) {
    case 'treadmill':
      return new TreadmillMap(world, hud);
    case 'parking':
      return new ParkingMap(world, hud);
    default:
      return new CircuitMap(world, hud);
  }
}

class Game {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(65, 1, 0.05, 3000);
  private world: RAPIER.World;
  private map: GameMap;
  private car: VehiclePhysics;
  private model = new CarModel();
  private input = new Input();
  private audio = new GameAudio();
  private pedals: Pedals;
  private gauge: Gauge;
  private shifter: Shifter;
  private smoke: Smoke;
  private sun: THREE.DirectionalLight;
  private ctx: MapContext;

  private camMode: CameraMode = 'chase';
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private accumulator = 0;
  private last = performance.now();
  private time = 0;
  private paused = true;
  private started = false;
  private offRoad = false;
  private smokeTimer = 0;
  private lastSpeed = 0;

  private msgEl = $('message');
  private msgTimer = 0;

  constructor(mapId: MapId) {
    const canvas = $('scene') as HTMLCanvasElement;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    this.world.timestep = PHYSICS_DT;
    const hud = $('hud');
    this.map = createMap(mapId, this.world, hud);
    this.scene.add(this.map.group);

    // sky + lights
    this.scene.background = new THREE.Color(0x9fc9ea);
    this.scene.fog = new THREE.Fog(0xb4d3ea, this.map.fog[0], this.map.fog[1]);
    this.scene.add(new THREE.HemisphereLight(0xdfefff, 0x4d6b35, 1.1));
    this.sun = new THREE.DirectionalLight(0xfff1d6, 2.4);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -40;
    sc.right = 40;
    sc.top = 40;
    sc.bottom = -40;
    sc.near = 1;
    sc.far = 200;
    this.sun.shadow.bias = -0.0005;
    this.scene.add(this.sun, this.sun.target);

    const spawn = this.map.spawn();
    this.car = new VehiclePhysics(this.world, spawn.pos, spawn.yaw);
    this.scene.add(this.model.root);
    this.smoke = new Smoke(this.scene);

    this.ctx = {
      car: this.car,
      input: this.input,
      time: 0,
      message: (t, s, k) => this.message(t, s, k),
      placeCar: (p) => this.placeCar(p),
    };

    const left = document.createElement('div');
    left.className = 'hud-left';
    hud.appendChild(left);
    this.gauge = new Gauge(left);
    this.pedals = new Pedals(left, this.input);
    const right = document.createElement('div');
    right.className = 'hud-right';
    hud.appendChild(right);
    this.shifter = new Shifter(right);
    this.shifter.onRequest = (gear) => this.shift(gear, true);
    this.shifter.onNeutral = () => {
      this.car.drivetrain.tryShift(0, this.input.clutch, this.car.forwardSpeed);
    };

    fillKeyLabels(this.map);
    $('view-btn').addEventListener('click', () => this.cycleCamera());
    $('help-btn').addEventListener('click', () => $('help').classList.toggle('hidden'));
    $('start-btn').addEventListener('click', () => this.start());
    window.addEventListener('resize', () => this.resize());
    this.resize();
    this.placeCar(spawn);
    // the parking lot is easiest to learn from above
    if (mapId === 'parking') this.setCamera('top');
    this.renderer.setAnimationLoop(() => this.frame());
  }

  private start() {
    this.audio.start();
    $('overlay').classList.add('hidden');
    this.paused = false;
    this.last = performance.now();
    if (!this.started) {
      this.started = true;
      this.message(`Hold ${key('clutch')} (clutch) and press ${key('ignition')} to start the engine`, 4);
    }
  }

  private resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    document.body.classList.toggle('compact', w < 900 || h < 620);
  }

  private message(text: string, secs = 2, kind = '') {
    this.msgEl.textContent = text;
    this.msgEl.className = `show ${kind}`;
    this.msgTimer = secs;
  }

  private cycleCamera() {
    const order: CameraMode[] = ['chase', 'cockpit', 'top'];
    this.setCamera(order[(order.indexOf(this.camMode) + 1) % order.length]);
  }

  private setCamera(mode: CameraMode) {
    this.camMode = mode;
    this.model.setFirstPerson(mode === 'cockpit');
    this.camera.fov = mode === 'cockpit' ? 72 : mode === 'top' ? 50 : 65;
    this.camera.updateProjectionMatrix();
    $('view-btn').textContent = CAMERA_LABEL[mode];
    this.snapCamera();
  }

  /** Ask the gearbox for a gear. Returns true if it went in. */
  private shift(gear: number, fromStick: boolean): boolean {
    const d = this.car.drivetrain;
    const ok = d.tryShift(gear, this.input.clutch, this.car.forwardSpeed);
    if (ok && gear !== 0) this.audio.clunk();
    if (!ok && !fromStick) this.shifter.refuse(gear);
    this.handleEvents();
    return ok;
  }

  private placeCar(p: Pose) {
    this.car.resetTo({ x: p.pos.x, y: p.pos.y, z: p.pos.z }, p.yaw);
    this.car.drivetrain.gear = 0;
    this.shifter.sync(0);
    this.snapCamera();
  }

  private resetCar() {
    const t = this.car.body.translation();
    this.placeCar(this.map.resetPose(new THREE.Vector3(t.x, 0, t.z)));
  }

  private snapCamera() {
    const pos = this.car.body.translation();
    const f = this.car.forward();
    this.camPos.set(pos.x - f.x * 7, pos.y + 2.6, pos.z - f.z * 7);
    this.camLook.set(pos.x, pos.y + 0.8, pos.z);
  }

  private handleAction(a: Action) {
    const d = this.car.drivetrain;
    switch (a) {
      case 'gear1': case 'gear2': case 'gear3': case 'gear4': case 'gear5':
        this.shift(Number(a.slice(4)), false);
        break;
      case 'gearR':
        this.shift(-1, false);
        break;
      case 'gearN':
        this.shift(0, false);
        break;
      case 'shiftUp': {
        const next = d.gear === -1 ? 0 : d.gear === 0 ? 1 : Math.min(5, d.gear + 1);
        this.shift(next, false);
        break;
      }
      case 'shiftDown': {
        const next = d.gear <= 0 ? (d.gear === 0 && this.car.forwardSpeed < 1 ? -1 : 0) : d.gear === 1 ? 0 : d.gear - 1;
        this.shift(next, false);
        break;
      }
      case 'ignition':
        d.ignition(this.input.clutch);
        break;
      case 'camera':
        this.cycleCamera();
        break;
      case 'reset':
        this.resetCar();
        this.message(this.map.id === 'parking' ? 'Challenge restarted' : 'Car reset', 1.5);
        break;
      case 'repair':
        if (d.blown || d.health < 1) {
          d.reset();
          this.shifter.sync(0);
          this.message(`Engine rebuilt. Clutch in + ${key('ignition')} to start`, 3);
        }
        break;
      case 'mapAction':
        this.map.mapAction?.(this.ctx);
        break;
      case 'help':
        $('help').classList.toggle('hidden');
        break;
      case 'mute':
        this.audio.setMuted(!this.audio.muted);
        this.message(this.audio.muted ? 'Sound off' : 'Sound on', 1);
        break;
      case 'pause':
        this.paused = true;
        $('overlay').classList.remove('hidden');
        $('start-btn').textContent = 'Resume';
        break;
    }
  }

  private handleEvents() {
    for (const e of this.car.drivetrain.drainEvents()) {
      switch (e) {
        case 'grind':
          this.audio.grind();
          this.message('GRRRIND! Press the clutch to change gear', 1.6, 'warn');
          break;
        case 'reverse-block':
          this.audio.grind();
          this.message('Stop the car before selecting reverse', 1.6, 'warn');
          break;
        case 'stall':
          this.audio.stall();
          this.message(`STALLED — clutch in, then ${key('ignition')} to restart`, 3, 'warn');
          break;
        case 'crank':
          this.audio.crank(SPEC.crankTime);
          break;
        case 'start':
          this.message('Engine running', 1.2, 'ok');
          break;
        case 'bump-start':
          this.message('Bump start!', 1.5, 'ok');
          break;
        case 'clutch-required':
          this.message(`Press the clutch (${key('clutch')}) or select neutral to crank`, 2, 'warn');
          break;
        case 'no-start':
          this.message(`Engine is destroyed — press ${key('repair')} to rebuild`, 2.5, 'bad');
          break;
        case 'blown':
          this.audio.blown();
          this.message(`💥 ENGINE BLOWN — over-revved! Press ${key('repair')} to rebuild`, 5, 'bad');
          for (let i = 0; i < 30; i++) this.smoke.emit(this.hoodPos(), 0x333333, 2);
          break;
      }
    }
  }

  private hoodPos(): THREE.Vector3 {
    return new THREE.Vector3(0, 0.4, 1.6).applyMatrix4(this.model.root.matrixWorld);
  }

  private physicsStep() {
    this.car.step(PHYSICS_DT, {
      throttle: this.input.throttle,
      brake: this.input.brake,
      clutch: this.input.clutch,
      steer: this.input.steer,
      handbrake: this.input.handbrake,
    });
    this.world.step();
    this.time += PHYSICS_DT;
    this.ctx.time = this.time;

    // off the paved surface: less grip and more drag
    const pos = this.car.body.translation();
    const off = this.map.isOffRoad(new THREE.Vector3(pos.x, 0, pos.z));
    if (off !== this.offRoad) {
      this.offRoad = off;
      for (let i = 0; i < 4; i++) this.car.controller.setWheelFrictionSlip(i, off ? 1.1 : i < 2 ? 2.1 : 1.95);
    }
    if (off) {
      const v = this.car.body.linvel();
      this.car.body.applyImpulse({ x: -v.x * 4, y: 0, z: -v.z * 4 }, true);
    }

    // the map may move the car (endless treadmill) — keep the camera with it
    const shift = this.map.step(this.ctx);
    if (shift) {
      this.camPos.add(shift);
      this.camLook.add(shift);
    }

    // collision thud
    const v = this.car.body.linvel();
    const speed = Math.hypot(v.x, v.z);
    if (this.lastSpeed - speed > 4) this.audio.impact((this.lastSpeed - speed) / 12);
    this.lastSpeed = speed;
  }

  private frame() {
    const now = performance.now();
    const dt = Math.min((now - this.last) / 1000, 0.1);
    this.last = now;

    if (!this.paused) {
      this.input.update(dt);
      for (const a of this.input.drainActions()) this.handleAction(a);
      this.accumulator += dt;
      let steps = 0;
      while (this.accumulator >= PHYSICS_DT && steps < 5) {
        this.physicsStep();
        this.accumulator -= PHYSICS_DT;
        steps++;
      }
      if (steps === 5) this.accumulator = 0;
      this.handleEvents();
    } else {
      this.input.drainActions();
    }

    this.syncVisuals(dt);
    this.map.update(dt, this.ctx);
    this.updateCamera(dt);
    this.updateHud(dt);
    this.renderer.render(this.scene, this.camera);
  }

  private syncVisuals(dt: number) {
    const b = this.car.body;
    const t = b.translation();
    const r = b.rotation();
    this.model.root.position.set(t.x, t.y, t.z);
    this.model.root.quaternion.set(r.x, r.y, r.z, r.w);
    this.model.root.updateMatrixWorld();
    const c = this.car.controller;
    const susp: number[] = [];
    const rot: number[] = [];
    for (let i = 0; i < 4; i++) {
      susp.push(c.wheelSuspensionLength(i) ?? CAR.suspensionRest);
      rot.push(c.wheelRotation(i) ?? 0);
    }
    const d = this.car.drivetrain;
    this.model.update(susp, rot, this.car.steerAngle, this.input.brake > 0.05, d.rpm);

    // shadows follow the car
    this.sun.position.set(t.x + 30, t.y + 60, t.z + 20);
    this.sun.target.position.set(t.x, t.y, t.z);

    // smoke: blown engine, overheating, or a cooking clutch
    this.smoke.update(dt);
    this.smokeTimer -= dt;
    if (this.smokeTimer <= 0 && !this.paused) {
      if (d.blown) {
        this.smoke.emit(this.hoodPos(), 0x2a2a2a, 1.4);
        this.smokeTimer = 0.06;
      } else if (d.heat > 0.6 || d.health < 0.5) {
        this.smoke.emit(this.hoodPos(), 0xdddddd, 1);
        this.smokeTimer = 0.18 - d.heat * 0.1;
      } else if (d.clutchTemp > 0.75) {
        this.smoke.emit(new THREE.Vector3(0, -0.2, 0.6).applyMatrix4(this.model.root.matrixWorld), 0xbbbbbb, 0.5);
        this.smokeTimer = 0.2;
      }
    }

    // keep the stick in sync with the gearbox (keyboard shifts, resets)
    this.shifter.sync(d.gear);

    // engine sound
    const rough = d.lugging ? 0.8 : d.limiterCut ? 0.5 : d.health < 0.5 ? 0.6 * (1 - d.health) : 0;
    this.audio.update(d.rpm, d.effThrottle, d.running, rough);
  }

  private updateCamera(dt: number) {
    const m = this.model.root;
    const pos = m.position;
    const f = this.car.forward();
    const flat = new THREE.Vector3(f.x, 0, f.z).normalize();

    if (this.camMode === 'cockpit') {
      const eye = this.model.eye.clone();
      const d = this.car.drivetrain;
      // engine vibration at high revs / limiter
      const vib = (d.running ? 0.0006 + (d.rpm / 9000) * 0.0012 : 0) + (d.limiterCut ? 0.002 : 0);
      eye.x += (Math.random() - 0.5) * vib;
      eye.y += (Math.random() - 0.5) * vib;
      const worldEye = eye.applyMatrix4(m.matrixWorld);
      const look = new THREE.Vector3(this.model.eye.x - this.car.steerAngle * 1.5, this.model.eye.y - 0.25, 10).applyMatrix4(m.matrixWorld);
      this.camera.position.copy(worldEye);
      this.camera.up.set(0, 1, 0).applyQuaternion(m.quaternion);
      this.camera.lookAt(look);
      return;
    }

    if (this.camMode === 'top') {
      // straight down, car pointing up the screen; height grows a little with speed
      const h = 20 + Math.min(Math.abs(this.car.forwardSpeed), 30) * 0.6;
      const desired = new THREE.Vector3(pos.x + flat.x * 2, pos.y + h, pos.z + flat.z * 2);
      this.camPos.lerp(desired, 1 - Math.exp(-dt * 6));
      this.camera.position.copy(this.camPos);
      this.camera.up.copy(flat);
      this.camera.lookAt(this.camPos.x, pos.y, this.camPos.z);
      return;
    }

    this.camera.up.set(0, 1, 0);
    // look backwards when reversing
    const dir = this.car.forwardSpeed < -2 && this.car.drivetrain.gear === -1 ? -1 : 1;
    const speed = Math.abs(this.car.forwardSpeed);
    const dist = 6.2 + Math.min(speed, 40) * 0.035;
    const desired = new THREE.Vector3(pos.x - flat.x * dist * dir, pos.y + 2.2, pos.z - flat.z * dist * dir);
    this.camPos.lerp(desired, 1 - Math.exp(-dt * 5));
    const lookTarget = new THREE.Vector3(pos.x + flat.x * 2 * dir, pos.y + 0.7, pos.z + flat.z * 2 * dir);
    this.camLook.lerp(lookTarget, 1 - Math.exp(-dt * 10));
    this.camera.position.copy(this.camPos);
    if (this.camera.position.y < 0.5) this.camera.position.y = 0.5;
    this.camera.lookAt(this.camLook);
    const fov = 65 + Math.min(speed, 50) * 0.15;
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  private updateHud(dt: number) {
    const d = this.car.drivetrain;
    this.gauge.draw({
      rpm: d.rpm,
      speedKmh: this.car.forwardSpeed * 3.6,
      gear: d.gear,
      running: d.running,
      blown: d.blown,
      health: d.health,
      heat: d.heat,
      clutchTemp: d.clutchTemp,
      lugging: d.lugging,
      limiter: d.limiterCut,
      time: this.time,
      shiftBand: d.gear >= 1 && d.gear <= 4 ? this.map.shiftBand?.() ?? null : null,
    });
    this.pedals.update();
    this.shifter.update(dt);

    if (this.msgTimer > 0) {
      this.msgTimer -= dt;
      if (this.msgTimer <= 0) this.msgEl.className = '';
    }
    // persistent hints
    const hint = $('hint');
    let h = '';
    if (d.blown) h = `ENGINE BLOWN — press ${key('repair')} to rebuild`;
    else if (!d.running && d.cranking === 0) h = `Engine off — hold ${key('clutch')} (clutch) + press ${key('ignition')}`;
    else if (d.lugging) h = 'Lugging! Downshift or press the clutch';
    else if (d.heat > 0.6) h = 'Engine overheating from over-revving — shift up!';
    else if (d.clutchTemp > 0.75) h = 'Clutch is burning — stop slipping it';
    hint.textContent = h;
    hint.classList.toggle('hidden', !h);
  }
}

/** Write the configured keys (keybindings.json) into the help panel and start screen. */
function fillKeyLabels(map?: GameMap) {
  const kbd = (b: Binding) => BINDINGS[b].map((c) => `<kbd>${keyName(c)}</kbd>`).join(' ');
  const gears: Binding[] = ['gear1', 'gear2', 'gear3', 'gear4', 'gear5', 'gearR', 'gearN'];
  const rows: [string, string][] = [
    [`${kbd('gas')} / ${kbd('brake')}`, 'Gas / brake'],
    [`${kbd('steerLeft')} / ${kbd('steerRight')}`, 'Steer left / right'],
    [kbd('clutch'), 'Clutch (hold; release slowly)'],
    [gears.map((b) => `<kbd>${key(b)}</kbd>`).join(' '), 'Gear 1–5 / R / N (clutch in!)'],
    [`${kbd('shiftUp')} / ${kbd('shiftDown')}`, 'Shift up / down'],
    [kbd('ignition'), 'Ignition (clutch in or neutral)'],
    [kbd('handbrake'), 'Handbrake'],
    [kbd('camera'), 'Camera: chase / cockpit / top-down'],
    [kbd('reset'), map?.id === 'parking' ? 'Restart challenge' : 'Reset car'],
    [kbd('repair'), 'Rebuild engine'],
  ];
  if (map?.mapActionLabel) rows.push([kbd('mapAction'), map.mapActionLabel]);
  rows.push([`${kbd('help')} / ${kbd('mute')} / ${kbd('pause')}`, 'Help / mute / pause']);
  $('help-keys').innerHTML = rows.map(([k, d]) => `<tr><td>${k}</td><td>${d}</td></tr>`).join('');
  document.querySelectorAll<HTMLElement>('kbd[data-key]').forEach((el) => {
    el.textContent = key(el.dataset.key as Binding);
  });
  $('view-btn').title = `Camera (${key('camera')})`;
  $('help-btn').title = `Controls (${key('help')})`;
}

/* ------------------------------------------------------------- homepage */

/** Little illustrations for the map cards. */
const MAP_ART: Record<MapId, string> = {
  circuit: `<svg viewBox="0 0 320 170" preserveAspectRatio="xMidYMid slice">
    <rect width="320" height="170" fill="#4f7d34"/>
    <path d="M60 135 L60 60 Q60 30 95 32 L150 40 Q175 45 185 70 Q195 95 225 85 L265 70 Q290 62 290 95 L285 125 Q280 145 250 145 L95 148 Q60 150 60 135Z"
      fill="none" stroke="#c8c8c8" stroke-width="22" stroke-linejoin="round"/>
    <path d="M60 135 L60 60 Q60 30 95 32 L150 40 Q175 45 185 70 Q195 95 225 85 L265 70 Q290 62 290 95 L285 125 Q280 145 250 145 L95 148 Q60 150 60 135Z"
      fill="none" stroke="#3b3d42" stroke-width="18" stroke-linejoin="round"/>
    <path d="M60 135 L60 60 Q60 30 95 32 L150 40 Q175 45 185 70 Q195 95 225 85 L265 70 Q290 62 290 95 L285 125 Q280 145 250 145 L95 148 Q60 150 60 135Z"
      fill="none" stroke="#f0d040" stroke-width="1.5" stroke-dasharray="6 6"/>
    <rect x="49" y="96" width="22" height="5" fill="#fff"/><rect x="49" y="96" width="5.5" height="5" fill="#111"/><rect x="60" y="96" width="5.5" height="5" fill="#111"/>
    <circle cx="20" cy="20" r="9" fill="#2f6b2a"/><circle cx="300" cy="25" r="11" fill="#2f6b2a"/><circle cx="150" cy="100" r="10" fill="#3b7d33"/>
  </svg>`,
  treadmill: `<svg viewBox="0 0 320 170" preserveAspectRatio="xMidYMid slice">
    <rect width="320" height="70" fill="#9fc9ea"/><rect y="70" width="320" height="100" fill="#5d8a3a"/>
    <polygon points="150,70 170,70 300,170 20,170" fill="#3d3f44"/>
    <polygon points="157,70 159,70 112,170 98,170" fill="#eee" opacity=".7"/>
    <polygon points="161,70 163,70 222,170 208,170" fill="#eee" opacity=".7"/>
    <g fill="#f0d040"><rect x="158.5" y="80" width="2" height="6"/><rect x="158" y="100" width="3" height="10"/><rect x="157" y="132" width="5" height="18"/></g>
    <g transform="translate(232 18)">
      <circle r="38" cx="38" cy="38" fill="#07080a" stroke="#3a3d44" stroke-width="3"/>
      <path d="M 14 58 A 30 30 0 0 1 20 16" stroke="#2b5fa8" stroke-width="6" fill="none"/>
      <path d="M 48 9 A 30 30 0 0 1 66 30" stroke="#5bff9a" stroke-width="7" fill="none"/>
      <path d="M 66 30 A 30 30 0 0 1 62 58" stroke="#c4161c" stroke-width="6" fill="none"/>
      <line x1="38" y1="38" x2="60" y2="20" stroke="#ff6a1f" stroke-width="3"/>
    </g>
  </svg>`,
  parking: `<svg viewBox="0 0 320 170" preserveAspectRatio="xMidYMid slice">
    <rect width="320" height="170" fill="#45474c"/>
    <g stroke="#f2f2f2" stroke-width="2">
      ${[0, 1, 2, 3, 4, 5, 6].map((i) => `<line x1="${30 + i * 40}" y1="0" x2="${30 + i * 40}" y2="55"/>`).join('')}
      <line x1="30" y1="55" x2="270" y2="55"/>
      ${[0, 1, 2, 3, 4].map((i) => `<line x1="${40 + i * 50}" y1="170" x2="${70 + i * 50}" y2="120"/>`).join('')}
    </g>
    <rect x="152" y="3" width="36" height="50" fill="#35e07a" opacity=".45"/>
    ${[0, 1, 3, 4, 5].map((i, k) => `<rect x="${38 + i * 40}" y="6" width="24" height="44" rx="4" fill="${['#2b5fa8', '#b3202a', '#c9c9c2', '#2f6b4a', '#d9a321'][k]}"/>`).join('')}
    <rect x="148" y="100" width="24" height="44" rx="4" fill="#f2f4f6" transform="rotate(-20 160 122)"/>
    <rect x="152" y="104" width="16" height="12" rx="2" fill="#2c3640" transform="rotate(-20 160 122)"/>
  </svg>`,
};

function selectedMap(): MapId | null {
  const id = new URLSearchParams(location.search).get('map');
  return MAPS.some((m) => m.id === id) ? (id as MapId) : null;
}

function showHome() {
  document.body.classList.add('home-mode');
  $('overlay').classList.add('hidden');
  const list = $('map-list');
  list.innerHTML = MAPS.map(
    (m) => `
    <a class="map-card ${m.id}" href="?map=${m.id}">
      <div class="map-art">${MAP_ART[m.id]}</div>
      <div class="map-body">
        <h3>${m.name}</h3>
        <div class="tagline">${m.tagline}</div>
        <p>${m.description}</p>
        <span class="go">Drive ▸</span>
      </div>
    </a>`,
  ).join('');
  // number keys pick a map too
  window.addEventListener('keydown', (e) => {
    if (disclaimerOpen()) return;
    const i = Number(e.key) - 1;
    if (i >= 0 && i < MAPS.length) location.search = `?map=${MAPS[i].id}`;
  });
}

function showMapIntro(id: MapId) {
  const info = mapInfo(id);
  $('map-name').textContent = info.name;
  $('map-tips').innerHTML = info.tips.map((t) => `<li>${t}</li>`).join('');
}

async function boot() {
  const id = selectedMap();
  if (!id) {
    showHome();
    await requireDisclaimer();
    return;
  }
  $('home').classList.add('hidden');
  showMapIntro(id);
  // load physics while the player reads, but don't build the game until they agree
  const physics = RAPIER.init();
  await requireDisclaimer();
  await physics;
  const game = new Game(id);
  (window as unknown as { game: Game }).game = game; // handy for debugging in the console
  $('loading').classList.add('hidden');
  $('start-btn').removeAttribute('disabled');
}

boot().catch((e) => {
  console.error(e);
  $('loading').textContent = `Failed to start: ${e}`;
});
