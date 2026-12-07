import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { CarModel } from '../CarModel.ts';
import { label as key } from '../Keybindings.ts';
import {
  fmtTime, makeGround, makeMountains, makePanel, makeTree, mulberry32, paintLine,
  type GameMap, type MapContext, type Pose,
} from './GameMap.ts';

/** A parking bay: rectangle centred at (x, z), long axis along `yaw`. */
interface Bay {
  x: number;
  z: number;
  yaw: number;
  halfW: number;
  halfL: number;
}

interface Challenge {
  name: string;
  hint: string;
  bay: Bay;
  start: Pose;
  best: { time: number; hits: number } | null;
}

// lot bounds (asphalt)
const LOT = { x0: -12, x1: 13, z0: -46, z1: 46 };
// car footprint (half width / half length) used for the "inside the bay" test
const CAR_HW = 0.82;
const CAR_HL = 2.12;
const PARK_HOLD = 1.5;
const PAINT = [0x2b5fa8, 0xb3202a, 0x2e2e33, 0xc9c9c2, 0x2f6b4a, 0xd9a321, 0xe8e8e8, 0x6b3fa0, 0x8a5a2b];

const fwdOf = (yaw: number) => new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
const sideOf = (yaw: number) => new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));

export class ParkingMap implements GameMap {
  readonly id = 'parking' as const;
  readonly fog: [number, number] = [120, 700];
  readonly group = new THREE.Group();
  readonly mapActionLabel = 'Next parking challenge';

  private world: RAPIER.World;
  private obstacles = new Set<number>();
  private touching = new Set<number>();
  private challenges: Challenge[];
  private current = 0;
  private attemptStart = -1;
  private hits = 0;
  private inside = 0; // corners inside the bay
  private stillFor = 0;
  private done = false;
  private lastResult: { time: number; hits: number } | null = null;

  private highlight: THREE.Mesh;
  private highlightMat = new THREE.MeshBasicMaterial({ color: 0x35e07a, transparent: true, opacity: 0.3, depthWrite: false });
  private marker: THREE.Group;
  private panel: HTMLDivElement;
  private panelTimer = 0;
  private ui!: { buttons: HTMLButtonElement[]; hint: HTMLElement; time: HTMLElement; hits: HTMLElement; status: HTMLElement };
  private pendingPlace = false;
  private paintIndex = 0;

  constructor(world: RAPIER.World, hud: HTMLElement) {
    this.world = world;
    const rnd = mulberry32(5);

    this.group.add(makeGround(world, RAPIER, 0, 0, 900, 900));
    this.group.add(makeMountains(0, 0, 420, 21));
    this.buildLot(world, rnd);

    // ---------- parallel parking: along the right-hand curb ----------
    const parallelBay: Bay = { x: -5.5, z: -10.4, yaw: 0, halfW: 1.25, halfL: 3.5 };
    for (const z of [-34, -28, -22, -16, -4.8, 1.2, 7.2]) this.parkCar(world, -5.45, z, 0, rnd);
    const white = new THREE.MeshBasicMaterial({ color: 0xf2f2f2 });
    // lane boundary + T marks at each end of the gap
    this.group.add(paintLine(-4.1, -38, -4.1, 10, 0.12, white));
    for (const dz of [-3.5, 3.5]) this.group.add(paintLine(-4.1, parallelBay.z + dz, -6.9, parallelBay.z + dz, 0.12, white));

    // ---------- perpendicular bays: left-hand side ----------
    const perpTarget = 11;
    let perpBay: Bay = { x: 0, z: 0, yaw: 0, halfW: 0, halfL: 0 };
    for (let i = 0; i < 18; i++) {
      const z = -36 + 2.7 * (i + 0.5);
      const bay: Bay = { x: 7.2, z, yaw: Math.PI / 2, halfW: 1.35, halfL: 2.8 };
      if (i === perpTarget) perpBay = bay;
      else if (i !== 4 && i !== 15) this.parkCar(world, bay.x + (rnd() - 0.5) * 0.2, z + (rnd() - 0.5) * 0.25, rnd() < 0.6 ? Math.PI / 2 : -Math.PI / 2, rnd);
      this.group.add(paintLine(4.4, -36 + 2.7 * i, 10, -36 + 2.7 * i, 0.12, white));
    }
    this.group.add(paintLine(4.4, -36 + 2.7 * 18, 10, -36 + 2.7 * 18, 0.12, white));
    this.group.add(paintLine(10, -36, 10, -36 + 2.7 * 18, 0.12, white));

    // ---------- 45° angled bays: right-hand side, far end ----------
    const yawA = -Math.PI / 4;
    const dir = fwdOf(yawA);
    const side = sideOf(yawA);
    const angTarget = 3;
    let angBay: Bay = perpBay;
    for (let i = 0; i < 6; i++) {
      const z0 = 16 + 3.82 * i;
      const c = new THREE.Vector3(-4.3, 0, z0).addScaledVector(dir, 2.9);
      const bay: Bay = { x: c.x, z: c.z, yaw: yawA, halfW: 1.35, halfL: 2.8 };
      if (i === angTarget) angBay = bay;
      else this.parkCar(world, c.x, c.z, yawA, rnd);
      for (const s of [-1, 1]) {
        const a = c.clone().addScaledVector(side, s * 1.35).addScaledVector(dir, -2.8);
        const b = c.clone().addScaledVector(side, s * 1.35).addScaledVector(dir, 2.8);
        this.group.add(paintLine(a.x, a.z, b.x, b.z, 0.12, white));
      }
    }
    // direction arrows on the aisle (one-way for the angled bays)
    const arrowMat = new THREE.MeshBasicMaterial({ color: 0xf2f2f2 });
    for (const z of [-30, -5, 20]) this.group.add(this.arrow(0, z, arrowMat));

    this.challenges = [
      {
        name: 'Parallel',
        hint: 'Pull up beside the car in front of the gap, then reverse in at an angle and straighten up.',
        bay: parallelBay,
        start: { pos: new THREE.Vector3(-1.6, 0.75, -30), yaw: 0 },
        best: null,
      },
      {
        name: 'Perpendicular',
        hint: 'Swing wide to the right, then turn in hard left. Or pass it and reverse in.',
        bay: perpBay,
        start: { pos: new THREE.Vector3(-1, 0.75, -30), yaw: 0 },
        best: null,
      },
      {
        name: 'Angled',
        hint: 'Drive forward along the aisle and turn right into the 45° bay in one smooth arc.',
        bay: angBay,
        start: { pos: new THREE.Vector3(-1.2, 0.75, 4), yaw: 0 },
        best: null,
      },
    ];

    // target highlight + floating marker
    this.highlight = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.highlightMat);
    this.highlight.rotation.order = 'YXZ';
    this.group.add(this.highlight);
    this.marker = new THREE.Group();
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(0.45, 1.1, 4),
      new THREE.MeshStandardMaterial({ color: 0x35e07a, emissive: 0x0d5a2a, flatShading: true }),
    );
    cone.rotation.x = Math.PI;
    this.marker.add(cone);
    this.group.add(this.marker);
    this.setChallenge(0);

    this.panel = makePanel(hud, 'parking');
    this.panel.innerHTML = `
      <div class="park-head">PARKING PRACTICE</div>
      <div class="park-list">
        ${this.challenges.map((c, i) => `<button data-ch="${i}"><span>${c.name}</span><small>—</small></button>`).join('')}
      </div>
      <div class="park-hint"></div>
      <div class="park-stats">
        <div><span>TIME</span><b data-k="time"></b></div>
        <div><span>HITS</span><b data-k="hits"></b></div>
      </div>
      <div class="park-status"></div>
      <div class="park-keys"><kbd>${key('mapAction')}</kbd> next · <kbd>${key('reset')}</kbd> retry · <kbd>${key('camera')}</kbd> camera</div>`;
    const q = <T extends HTMLElement>(sel: string) => this.panel.querySelector<T>(sel)!;
    this.ui = {
      buttons: [...this.panel.querySelectorAll<HTMLButtonElement>('[data-ch]')],
      hint: q('.park-hint'),
      time: q('[data-k="time"]'),
      hits: q('[data-k="hits"]'),
      status: q('.park-status'),
    };
    this.panel.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-ch]');
      if (el) {
        this.setChallenge(Number(el.dataset.ch));
        this.pendingPlace = true;
      }
    });
  }

  private buildLot(world: RAPIER.World, rnd: () => number) {
    const w = LOT.x1 - LOT.x0;
    const l = LOT.z1 - LOT.z0;
    const asphalt = new THREE.Mesh(
      new THREE.PlaneGeometry(w, l),
      new THREE.MeshStandardMaterial({ color: 0x45474c, roughness: 0.95 }),
    );
    asphalt.rotation.x = -Math.PI / 2;
    asphalt.position.set((LOT.x0 + LOT.x1) / 2, 0.02, (LOT.z0 + LOT.z1) / 2);
    asphalt.receiveShadow = true;
    this.group.add(asphalt);

    // raised sidewalk / curb behind the parallel spots (wheels bump up onto it)
    const concrete = new THREE.MeshStandardMaterial({ color: 0xb9b6ad, roughness: 0.9, flatShading: true });
    const curb = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.15, 50), concrete);
    curb.position.set(-8.3, 0.075, -14);
    curb.receiveShadow = true;
    curb.castShadow = true;
    this.group.add(curb);
    world.createCollider(RAPIER.ColliderDesc.cuboid(1.3, 0.075, 25).setTranslation(-8.3, 0.075, -14).setFriction(0.9));
    const curbEdge = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.16, 50), new THREE.MeshStandardMaterial({ color: 0xd8d4c8 }));
    curbEdge.position.set(-7.0, 0.08, -14);
    this.group.add(curbEdge);

    // perimeter barriers
    const wallMat = new THREE.MeshStandardMaterial({ color: 0x9a9890, roughness: 0.9, flatShading: true });
    const walls: [number, number, number, number][] = [
      [LOT.x0 - 0.3, (LOT.z0 + LOT.z1) / 2, 0.3, l / 2 + 0.6],
      [LOT.x1 + 0.3, (LOT.z0 + LOT.z1) / 2, 0.3, l / 2 + 0.6],
      [(LOT.x0 + LOT.x1) / 2, LOT.z0 - 0.3, w / 2, 0.3],
      [(LOT.x0 + LOT.x1) / 2, LOT.z1 + 0.3, w / 2, 0.3],
    ];
    for (const [x, z, hx, hz] of walls) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(hx * 2, 0.8, hz * 2), wallMat);
      m.position.set(x, 0.4, z);
      m.castShadow = true;
      m.receiveShadow = true;
      this.group.add(m);
      const c = world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 0.4, hz).setTranslation(x, 0.4, z));
      this.obstacles.add(c.handle);
    }

    // light poles
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x5b5e64, flatShading: true });
    const lampMat = new THREE.MeshStandardMaterial({ color: 0xfff4d0, emissive: 0x665a30 });
    for (const z of [-30, 0, 30]) {
      for (const x of [LOT.x1 - 0.8, LOT.x0 + 0.8]) {
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 8, 6), poleMat);
        pole.position.set(x, 4, z);
        pole.castShadow = true;
        this.group.add(pole);
        const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.2, 0.4), lampMat);
        lamp.position.set(x + (x > 0 ? -0.4 : 0.4), 8, z);
        this.group.add(lamp);
        const c = world.createCollider(RAPIER.ColliderDesc.cylinder(4, 0.14).setTranslation(x, 4, z));
        this.obstacles.add(c.handle);
      }
    }

    // a building on the far side + trees around the lot
    const bld = new THREE.Mesh(new THREE.BoxGeometry(30, 9, 14), new THREE.MeshStandardMaterial({ color: 0xc8b8a0, flatShading: true }));
    bld.position.set(0, 4.5, LOT.z1 + 12);
    bld.castShadow = true;
    this.group.add(bld);
    const sign = new THREE.Mesh(new THREE.BoxGeometry(14, 1.6, 0.3), new THREE.MeshStandardMaterial({ color: 0xe0141c }));
    sign.position.set(0, 7.5, LOT.z1 + 4.9);
    this.group.add(sign);
    for (let i = 0; i < 160; i++) {
      const a = rnd() * Math.PI * 2;
      const r = 60 + rnd() * 160;
      const tree = makeTree(rnd, 0.7 + rnd() * 0.8);
      tree.position.set(Math.cos(a) * r, 0, Math.sin(a) * r);
      this.group.add(tree);
    }
  }

  private arrow(x: number, z: number, mat: THREE.Material): THREE.Mesh {
    const s = new THREE.Shape();
    s.moveTo(-0.25, -1.2);
    s.lineTo(0.25, -1.2);
    s.lineTo(0.25, 0.2);
    s.lineTo(0.7, 0.2);
    s.lineTo(0, 1.2);
    s.lineTo(-0.7, 0.2);
    s.lineTo(-0.25, 0.2);
    s.closePath();
    const m = new THREE.Mesh(new THREE.ShapeGeometry(s), mat);
    m.rotation.x = -Math.PI / 2;
    m.rotation.z = Math.PI; // point toward +z
    m.position.set(x, 0.03, z);
    return m;
  }

  private parkCar(world: RAPIER.World, x: number, z: number, yaw: number, rnd: () => number) {
    // walk the palette (with a random skip) so neighbours rarely share a colour
    this.paintIndex = (this.paintIndex + 1 + Math.floor(rnd() * 3)) % PAINT.length;
    const car = CarModel.parked(PAINT[this.paintIndex]);
    car.position.set(x, 0.505, z);
    car.rotation.y = yaw;
    this.group.add(car);
    const q = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    const c = world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.8, 0.55, 2.1).setTranslation(x, 0.7, z).setRotation(q).setFriction(0.5),
    );
    this.obstacles.add(c.handle);
  }

  private setChallenge(i: number) {
    this.current = i;
    const b = this.challenges[i].bay;
    this.highlight.scale.set(b.halfW * 2, b.halfL * 2, 1);
    this.highlight.rotation.set(-Math.PI / 2, b.yaw, 0);
    this.highlight.position.set(b.x, 0.04, b.z);
    this.marker.position.set(b.x, 2.6, b.z);
    this.done = false;
    this.stillFor = 0;
    this.hits = 0;
    this.attemptStart = -1;
    this.lastResult = null;
  }

  spawn(): Pose {
    return this.challenges[this.current].start;
  }

  resetPose(): Pose {
    // reset = restart the current challenge
    this.setChallenge(this.current);
    return this.challenges[this.current].start;
  }

  isOffRoad(pos: THREE.Vector3): boolean {
    return pos.x < LOT.x0 || pos.x > LOT.x1 || pos.z < LOT.z0 || pos.z > LOT.z1;
  }

  mapAction(ctx: MapContext) {
    this.setChallenge((this.current + 1) % this.challenges.length);
    ctx.placeCar(this.challenges[this.current].start);
    ctx.message(`${this.challenges[this.current].name} parking`, 2);
  }

  /** How many of the car's four corners are inside the bay. */
  private cornersInside(ctx: MapContext): number {
    const t = ctx.car.body.translation();
    const f = ctx.car.forward();
    const fwd = new THREE.Vector3(f.x, 0, f.z).normalize();
    const side = new THREE.Vector3(fwd.z, 0, -fwd.x);
    const b = this.challenges[this.current].bay;
    const bf = fwdOf(b.yaw);
    const bs = sideOf(b.yaw);
    let n = 0;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const px = t.x + side.x * sx * CAR_HW + fwd.x * sz * CAR_HL - b.x;
        const pz = t.z + side.z * sx * CAR_HW + fwd.z * sz * CAR_HL - b.z;
        const lx = px * bs.x + pz * bs.z;
        const lz = px * bf.x + pz * bf.z;
        if (Math.abs(lx) <= b.halfW && Math.abs(lz) <= b.halfL) n++;
      }
    }
    return n;
  }

  step(ctx: MapContext): THREE.Vector3 | null {
    if (this.pendingPlace) {
      this.pendingPlace = false;
      ctx.placeCar(this.challenges[this.current].start);
      ctx.message(`${this.challenges[this.current].name} parking`, 2);
    }
    if (this.attemptStart < 0) this.attemptStart = ctx.time;

    // bumps into parked cars / walls / poles
    const now = new Set<number>();
    for (const c of ctx.car.colliders) {
      this.world.contactPairsWith(c, (other) => {
        if (!this.obstacles.has(other.handle)) return;
        this.world.contactPair(c, other, (manifold) => {
          if (manifold.numContacts() > 0) now.add(other.handle);
        });
      });
    }
    for (const h of now) {
      if (!this.touching.has(h) && !this.done) {
        this.hits++;
        ctx.message(`Bump! (${this.hits})`, 1.2, 'warn');
      }
    }
    this.touching = now;

    this.inside = this.cornersInside(ctx);
    const stopped = Math.abs(ctx.car.forwardSpeed) < 0.15;
    if (!this.done && this.inside === 4 && stopped) {
      this.stillFor += 1 / 60;
      if (this.stillFor >= PARK_HOLD) {
        this.done = true;
        const ch = this.challenges[this.current];
        const time = ctx.time - this.attemptStart;
        this.lastResult = { time, hits: this.hits };
        const better = !ch.best || this.hits < ch.best.hits || (this.hits === ch.best.hits && time < ch.best.time);
        if (better) ch.best = { time, hits: this.hits };
        ctx.message(
          `🅿 Parked! ${fmtTime(time)} · ${this.hits} hit${this.hits === 1 ? '' : 's'} ${'★'.repeat(this.stars(time, this.hits))} — ${key('mapAction')} for next`,
          4,
          'ok',
        );
      }
    } else if (!(this.inside === 4 && stopped)) {
      this.stillFor = 0;
    }
    return null;
  }

  private stars(time: number, hits: number) {
    if (hits === 0 && time < 45) return 3;
    if (hits <= 1 && time < 90) return 2;
    return 1;
  }

  update(dt: number, ctx: MapContext) {
    // highlight colour: green = target, bright = all corners in, gold = done
    const pulse = 0.22 + Math.sin(ctx.time * 4) * 0.08;
    if (this.done) {
      this.highlightMat.color.setHex(0xffc83a);
      this.highlightMat.opacity = 0.45;
    } else if (this.inside === 4) {
      this.highlightMat.color.setHex(0x5bff9a);
      this.highlightMat.opacity = 0.45;
    } else {
      this.highlightMat.color.setHex(0x35e07a);
      this.highlightMat.opacity = pulse;
    }
    this.marker.visible = !this.done;
    this.marker.position.y = 2.6 + Math.sin(ctx.time * 3) * 0.25;
    this.marker.rotation.y += dt * 1.5;

    this.panelTimer -= dt;
    if (this.panelTimer > 0) return;
    this.panelTimer = 0.1;
    const ch = this.challenges[this.current];
    const elapsed = this.lastResult ? this.lastResult.time : this.attemptStart >= 0 ? ctx.time - this.attemptStart : 0;
    const status = this.done
      ? `<b class="good">PARKED</b> ${'★'.repeat(this.stars(this.lastResult!.time, this.lastResult!.hits))}`
      : this.inside === 4
        ? Math.abs(ctx.car.forwardSpeed) < 0.15
          ? `<b class="good">Hold still… ${Math.max(0, PARK_HOLD - this.stillFor).toFixed(1)} s</b>`
          : '<b class="good">Inside — now stop</b>'
        : `${this.inside}/4 corners in the bay`;
    this.ui.buttons.forEach((btn, i) => {
      const c = this.challenges[i];
      btn.classList.toggle('active', i === this.current);
      btn.querySelector('small')!.textContent = c.best ? `${fmtTime(c.best.time)} · ${c.best.hits} hit${c.best.hits === 1 ? '' : 's'}` : '—';
    });
    this.ui.hint.textContent = ch.hint;
    this.ui.time.textContent = fmtTime(elapsed);
    this.ui.hits.textContent = String(this.hits);
    this.ui.hits.className = this.hits ? 'bad' : '';
    this.ui.status.innerHTML = status;
  }
}
