import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import type { VehiclePhysics } from '../VehiclePhysics.ts';
import type { Input } from '../Input.ts';

export type MapId = 'circuit' | 'treadmill' | 'parking';

export interface Pose {
  pos: THREE.Vector3;
  yaw: number;
}

/** What a map gets to see every step / frame. */
export interface MapContext {
  car: VehiclePhysics;
  input: Input;
  time: number;
  message(text: string, secs?: number, kind?: string): void;
  /** Put the car at a pose (used by maps that restart challenges). */
  placeCar(pose: Pose): void;
}

export interface GameMap {
  readonly id: MapId;
  readonly group: THREE.Group;
  /** Fog distances [near, far]. */
  readonly fog: [number, number];
  spawn(): Pose;
  /** Where the car goes when the player presses reset, given where it is now. */
  resetPose(carPos: THREE.Vector3): Pose;
  /** Off the paved surface (less grip, more drag)? */
  isOffRoad(pos: THREE.Vector3): boolean;
  /**
   * After each physics step. May return a world offset the car was moved by
   * (the treadmill recentres the car), so cameras etc. can follow seamlessly.
   */
  step(ctx: MapContext): THREE.Vector3 | null;
  /** Once per rendered frame (HUD, visuals). */
  update(dt: number, ctx: MapContext): void;
  /** The map-specific key (see keybindings "mapAction"). */
  mapAction?(ctx: MapContext): void;
  /** Description of what mapAction does, for the help panel. */
  readonly mapActionLabel?: string;
  /** Optional green "shift now" band drawn on the rev counter. */
  shiftBand?(): [number, number] | null;
}

export interface MapInfo {
  id: MapId;
  name: string;
  tagline: string;
  description: string;
  tips: string[];
}

export const MAPS: MapInfo[] = [
  {
    id: 'circuit',
    name: 'Hillside Circuit',
    tagline: '1.6 km race track',
    description: 'A twisty circuit with kerbs, tyre walls and a hairpin. Set lap times.',
    tips: [
      'Brake and downshift before corners, then power out.',
      'A lap counts once you have driven most of the track and cross the start line on the road.',
    ],
  },
  {
    id: 'treadmill',
    name: 'Shift Treadmill',
    tagline: 'Endless straight — shift practice',
    description:
      'An infinite straight road with a shift coach. Hit the green band on the rev counter and get graded on every shift.',
    tips: [
      'Upshift when the needle is in the green band on the rev counter.',
      'Performance mode wants high rpm, Economy mode wants short shifts — toggle with the map key.',
      'Downshifts: blip the gas with the clutch in so the revs match when you let it out.',
    ],
  },
  {
    id: 'parking',
    name: 'Parking Lot',
    tagline: 'Parallel · Perpendicular · Angled',
    description:
      'Practise slow-speed clutch control. Park inside the glowing bay without touching other cars, then stop.',
    tips: [
      'Feather the clutch at idle — you barely need any gas.',
      'The top-down camera makes judging the bay much easier.',
      'Fully inside the green bay and stopped for 1.5 s = parked.',
    ],
  },
];

export function mapInfo(id: MapId): MapInfo {
  return MAPS.find((m) => m.id === id) ?? MAPS[0];
}

/* ------------------------------------------------------------------ helpers */

/** Make a small HUD panel in the top-left area. */
export function makePanel(hud: HTMLElement, cls = ''): HTMLDivElement {
  const el = document.createElement('div');
  el.className = `map-panel ${cls}`;
  hud.querySelector('.top-left')!.appendChild(el);
  return el;
}

export function fmtTime(t: number) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}

/** Seeded PRNG so scenery is identical on every load. */
export function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const treeTrunkGeo = new THREE.CylinderGeometry(0.25, 0.35, 2, 6);
const treeConeGeo = new THREE.ConeGeometry(1.8, 4.5, 7);
const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2b, flatShading: true });
const leafMats = [0x2f6b2a, 0x3b7d33, 0x285e2a, 0x4a8a3a].map(
  (c) => new THREE.MeshStandardMaterial({ color: c, flatShading: true, roughness: 0.9 }),
);

/** Low-poly pine tree. */
export function makeTree(rnd: () => number, scale: number): THREE.Group {
  const tree = new THREE.Group();
  const trunk = new THREE.Mesh(treeTrunkGeo, trunkMat);
  trunk.position.y = 1;
  trunk.castShadow = true;
  tree.add(trunk);
  const mat = leafMats[Math.floor(rnd() * leafMats.length)];
  const leaves = new THREE.Mesh(treeConeGeo, mat);
  leaves.position.y = 4;
  leaves.castShadow = true;
  tree.add(leaves);
  if (rnd() < 0.5) {
    const top = new THREE.Mesh(treeConeGeo, mat);
    top.scale.setScalar(0.7);
    top.position.y = 5.8;
    top.castShadow = true;
    tree.add(top);
  }
  tree.scale.setScalar(scale);
  tree.rotation.y = rnd() * Math.PI;
  return tree;
}

/** Ring of distant low-poly mountains around (cx, cz). */
export function makeMountains(cx: number, cz: number, radius: number, seed = 3): THREE.Group {
  const rnd = mulberry32(seed);
  const g = new THREE.Group();
  const mMat = new THREE.MeshStandardMaterial({ color: 0x6f8a78, flatShading: true, roughness: 1 });
  const snow = new THREE.MeshStandardMaterial({ color: 0xeef2f4, flatShading: true });
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + rnd() * 0.2;
    const d = radius + rnd() * 120;
    const h = 90 + rnd() * 140;
    const m = new THREE.Mesh(new THREE.ConeGeometry(110 + rnd() * 80, h, 6), mMat);
    m.position.set(cx + Math.cos(a) * d, h / 2 - 5, cz + Math.sin(a) * d);
    m.rotation.y = rnd() * 3;
    g.add(m);
    if (h > 170) {
      const cap = new THREE.Mesh(new THREE.ConeGeometry(38, h * 0.25, 6), snow);
      cap.position.set(m.position.x, h - 5 - h * 0.125 + 1, m.position.z);
      cap.rotation.y = m.rotation.y;
      g.add(cap);
    }
  }
  return g;
}

/** Large grass ground plane with subtle colour variation + its physics collider. */
export function makeGround(world: RAPIER.World, R: typeof RAPIER, cx: number, cz: number, sx: number, sz: number): THREE.Mesh {
  const geo = new THREE.PlaneGeometry(sx, sz, Math.min(120, Math.round(sx / 20)), Math.min(120, Math.round(sz / 20)));
  geo.rotateX(-Math.PI / 2);
  const rnd = mulberry32(7);
  const colors: number[] = [];
  const base = new THREE.Color(0x5d8a3a);
  for (let i = 0; i < geo.getAttribute('position').count; i++) {
    const c = base.clone().offsetHSL((rnd() - 0.5) * 0.03, 0, (rnd() - 0.5) * 0.06);
    colors.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  const ground = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }));
  ground.position.set(cx, 0, cz);
  ground.receiveShadow = true;
  world.createCollider(R.ColliderDesc.cuboid(sx / 2, 1, sz / 2).setTranslation(cx, -1, cz).setFriction(1.0));
  return ground;
}

/** Flat painted line on the ground between two points. */
export function paintLine(x1: number, z1: number, x2: number, z2: number, width: number, mat: THREE.Material, y = 0.025): THREE.Mesh {
  const len = Math.hypot(x2 - x1, z2 - z1);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(width, len), mat);
  m.rotation.order = 'YXZ';
  m.rotation.set(-Math.PI / 2, Math.atan2(x2 - x1, z2 - z1), 0);
  m.position.set((x1 + x2) / 2, y, (z1 + z2) / 2);
  m.receiveShadow = true;
  return m;
}
