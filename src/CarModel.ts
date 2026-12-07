import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR } from './VehiclePhysics.ts';

/**
 * Low-poly 80s hatchback coupe (white over black two-tone, pop-up headlights,
 * full-width tail light bar, duck-tail spoiler) inspired by the AE86 reference.
 *
 * Car-local axes: +Z forward, +Y up, +X left. The model origin is the physics
 * body origin, which rests ~GROUND above the road.
 */
const GROUND = 0.505;

const MAT = {
  white: new THREE.MeshStandardMaterial({ color: 0xf2f4f6, roughness: 0.45, metalness: 0.1, flatShading: true }),
  black: new THREE.MeshStandardMaterial({ color: 0x18191b, roughness: 0.6, metalness: 0.1, flatShading: true }),
  glass: new THREE.MeshStandardMaterial({ color: 0x2c3640, roughness: 0.15, metalness: 0.4, flatShading: true, side: THREE.DoubleSide }),
  liner: new THREE.MeshStandardMaterial({ color: 0x0d0d0e, roughness: 1, side: THREE.BackSide }),
  tire: new THREE.MeshStandardMaterial({ color: 0x1c1c1c, roughness: 0.9, flatShading: true }),
  rim: new THREE.MeshStandardMaterial({ color: 0x9aa0a6, roughness: 0.35, metalness: 0.7, flatShading: true }),
  red: new THREE.MeshStandardMaterial({ color: 0xc0151b, roughness: 0.3, emissive: 0x300000, flatShading: true }),
  amber: new THREE.MeshStandardMaterial({ color: 0xe09a1a, roughness: 0.3, emissive: 0x201000, flatShading: true }),
  plate: new THREE.MeshStandardMaterial({ color: 0xe8e8d8, roughness: 0.6, flatShading: true }),
  interior: new THREE.MeshStandardMaterial({ color: 0x3a3b40, roughness: 0.85, flatShading: true }),
  interiorLight: new THREE.MeshStandardMaterial({ color: 0x55575d, roughness: 0.8, flatShading: true }),
  carpet: new THREE.MeshStandardMaterial({ color: 0x2a2b2f, roughness: 1 }),
  seat: new THREE.MeshStandardMaterial({ color: 0x46474c, roughness: 0.95, flatShading: true }),
  gauge: new THREE.MeshStandardMaterial({ color: 0x0b0b0c, roughness: 0.4, emissive: 0x0a0f14 }),
};

const STATIC_RED = new THREE.MeshStandardMaterial({ color: 0xc0151b, roughness: 0.3, emissive: 0x300000, flatShading: true });
const parkedCache = new Map<number, { mat: THREE.Material; geo: THREE.BufferGeometry }[]>();

type P = [number, number]; // [z, height above ground]

/** Extrude a side profile (z, h) across the car's width, centred on x = offsetX. */
function extrudeSide(pts: P[], width: number, mat: THREE.Material, offsetX = 0): THREE.Mesh {
  const shape = new THREE.Shape();
  shape.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) shape.lineTo(pts[i][0], pts[i][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: width, bevelEnabled: false, curveSegments: 4 });
  // shape (sx, sy, d) -> car (x = -d, y = sy, z = sx)
  geo.rotateY(-Math.PI / 2);
  geo.translate(width / 2 + offsetX, -GROUND, 0);
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** Points along the top half of a wheel arch, travelling from +z to -z. */
function arch(cz: number, ch: number, r: number, segs = 5): P[] {
  const out: P[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI;
    out.push([cz + Math.cos(a) * r, ch + Math.sin(a) * r]);
  }
  return out;
}

function quad(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, mat: THREE.Material): THREE.Mesh {
  const g = new THREE.BufferGeometry();
  const v = [a, b, c, a, c, d].flatMap((p) => [p.x, p.y, p.z]);
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, mat);
  return m;
}

function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y - GROUND, z);
  m.castShadow = true;
  return m;
}

export class CarModel {
  readonly root = new THREE.Group();
  /** Parts hidden in first-person view (roof, pillars, glass). */
  readonly cabinExterior = new THREE.Group();
  /** Parts only visible in first-person view. */
  readonly interior = new THREE.Group();
  readonly wheels: THREE.Group[] = [];
  readonly steeringWheel = new THREE.Group();
  readonly brakeLights: THREE.Mesh[] = [];
  /** Eye position for the first-person camera (right-hand drive). */
  readonly eye = new THREE.Vector3(-0.36, 1.13 - GROUND, -0.32);
  private tachNeedle!: THREE.Mesh;

  constructor() {
    const W = 1.63;
    const r = CAR.wheelRadius;
    const fz = CAR.wheelPositions[0].z;
    const rz = CAR.wheelPositions[2].z;
    const AR = 0.4; // arch radius
    const AH = r; // arch centre height

    // ---------- main body (white) with wheel arches ----------
    const body: P[] = [
      [-2.1, 0.22],
      [-2.13, 0.55],
      [-2.08, 0.84],
      [-1.78, 0.9],
      [1.0, 0.88],
      [2.05, 0.74],
      [2.2, 0.62],
      [2.2, 0.4],
      [2.12, 0.22],
      ...arch(fz, AH, AR),
      ...arch(rz, AH, AR),
    ];
    this.root.add(extrudeSide(body, W, MAT.white));

    // ---------- black lower skirt + bumpers (panda two-tone) ----------
    const skirtTop = 0.44;
    const ax = Math.sqrt(AR * AR - (skirtTop - AH) ** 2);
    const skirtW = W + 0.012;
    const skirt: P[][] = [
      [[-2.12, 0.2], [-2.14, 0.5], [rz - ax, skirtTop], [rz - AR, 0.2]],
      [[rz + AR, 0.2], [rz + ax, skirtTop], [fz - ax, skirtTop], [fz - AR, 0.2]],
      [[fz + AR, 0.2], [fz + ax, skirtTop], [2.22, 0.46], [2.15, 0.2]],
    ];
    for (const s of skirt) this.root.add(extrudeSide(s, skirtW, MAT.black));
    // dark wheel-arch liners so the arch walls don't pick up sky/ground light
    for (const z of [fz, rz]) {
      const liner = new THREE.Mesh(new THREE.CylinderGeometry(AR - 0.005, AR - 0.005, W - 0.01, 10, 1, true, 0, Math.PI), MAT.liner);
      liner.rotation.set(0, 0, Math.PI / 2);
      liner.rotateY(-Math.PI / 2);
      liner.position.set(0, AH - GROUND, z);
      this.root.add(liner);
    }
    // thin black pinstripe above the skirt
    const stripe: P[] = [
      [rz + ax + 0.02, 0.5],
      [fz - ax - 0.02, 0.5],
      [fz - ax - 0.02, 0.53],
      [rz + ax + 0.02, 0.53],
    ];
    this.root.add(extrudeSide(stripe, skirtW, MAT.black));

    // ---------- greenhouse ----------
    const roofW = 1.34;
    const gh: P[] = [
      [-1.78, 0.9],
      [-0.6, 1.3],
      [0.22, 1.33],
      [1.0, 0.88],
    ];
    // body-coloured pillars/roof shell, then glass overlays
    this.cabinExterior.add(extrudeSide(gh, roofW, MAT.white));
    const hx = roofW / 2 + 0.004;
    for (const side of [1, -1]) {
      const x = hx * side;
      // door glass and rear quarter glass
      const door: P[] = [[-0.2, 0.96], [0.15, 1.27], [0.2, 1.27], [0.9, 0.95]];
      const quarter: P[] = [[-1.48, 0.96], [-0.62, 1.26], [-0.32, 1.27], [-0.32, 0.96]];
      for (const poly of [door, quarter]) {
        const v = poly.map(([z, h]) => new THREE.Vector3(x, h - GROUND, z));
        const m = side > 0 ? quad(v[3], v[2], v[1], v[0], MAT.glass) : quad(v[0], v[1], v[2], v[3], MAT.glass);
        this.cabinExterior.add(m);
      }
    }
    // windshield + rear glass, slightly proud of the shell
    const ws = (z: number, h: number, x: number) => new THREE.Vector3(x, h - GROUND, z);
    const inset = 0.08;
    this.cabinExterior.add(
      quad(ws(0.96, 0.91, hx - inset), ws(0.96, 0.91, -hx + inset), ws(0.26, 1.32, -hx + inset), ws(0.26, 1.32, hx - inset), MAT.glass),
    );
    this.cabinExterior.add(
      quad(ws(-1.72, 0.93, -hx + inset), ws(-1.72, 0.93, hx - inset), ws(-0.66, 1.3, hx - inset), ws(-0.66, 1.3, -hx + inset), MAT.glass),
    );
    // nudge windshields outwards along their normals to avoid z-fighting
    for (const m of this.cabinExterior.children.slice(-2) as THREE.Mesh[]) {
      const n = new THREE.Vector3().fromBufferAttribute(m.geometry.getAttribute('normal') as THREE.BufferAttribute, 0);
      m.position.addScaledVector(n, 0.006);
    }
    this.root.add(this.cabinExterior);

    // ---------- details ----------
    // duck-tail spoiler
    const sp = box(1.5, 0.05, 0.32, MAT.black, 0, 0.95, -1.86);
    sp.rotation.x = 0.25;
    this.root.add(sp);
    this.root.add(box(0.05, 0.07, 0.25, MAT.black, 0.6, 0.91, -1.84));
    this.root.add(box(0.05, 0.07, 0.25, MAT.black, -0.6, 0.91, -1.84));
    // tail light bar
    const tail = box(1.56, 0.13, 0.03, MAT.red, 0, 0.72, -2.105);
    this.root.add(tail);
    this.brakeLights.push(tail);
    this.root.add(box(0.14, 0.13, 0.031, MAT.amber, 0.72, 0.72, -2.104));
    this.root.add(box(0.14, 0.13, 0.031, MAT.amber, -0.72, 0.72, -2.104));
    this.root.add(box(0.5, 0.13, 0.02, MAT.plate, 0, 0.36, -2.15));
    // pop-up headlight lids (closed) + nose slot + turn signals
    for (const s of [1, -1]) {
      const lid = box(0.42, 0.02, 0.36, MAT.white, s * 0.52, 0.775, 1.83);
      lid.rotation.x = 0.13;
      this.root.add(lid);
      this.root.add(box(0.44, 0.012, 0.012, MAT.black, s * 0.52, 0.79, 1.64));
      this.root.add(box(0.44, 0.012, 0.012, MAT.black, s * 0.52, 0.76, 2.0));
      this.root.add(box(0.22, 0.05, 0.03, MAT.amber, s * 0.6, 0.4, 2.215));
      // side mirrors
      const mirror = box(0.06, 0.09, 0.14, MAT.black, s * 0.85, 0.98, 0.78);
      this.root.add(mirror);
      // door handle
      this.root.add(box(0.012, 0.025, 0.12, MAT.black, s * (W / 2 + 0.005), 0.82, -0.05));
    }
    this.root.add(box(1.2, 0.05, 0.03, MAT.black, 0, 0.58, 2.205));
    this.root.add(box(0.5, 0.12, 0.02, MAT.plate, 0, 0.34, 2.23));

    // ---------- wheels ----------
    for (let i = 0; i < 4; i++) {
      const p = CAR.wheelPositions[i];
      const g = new THREE.Group();
      g.position.set(p.x, p.y - 0.2, p.z);
      const spin = new THREE.Group();
      g.add(spin);
      const tire = new THREE.Mesh(new THREE.CylinderGeometry(r, r, 0.2, 14), MAT.tire);
      tire.rotation.z = Math.PI / 2;
      tire.castShadow = true;
      spin.add(tire);
      const out = p.x > 0 ? 1 : -1;
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.62, r * 0.62, 0.21, 8), MAT.rim);
      rim.rotation.z = Math.PI / 2;
      spin.add(rim);
      for (let k = 0; k < 4; k++) {
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.02, r * 1.15, 0.05), MAT.black);
        spoke.position.x = out * 0.107;
        spoke.rotation.x = (k / 4) * Math.PI;
        spin.add(spoke);
      }
      this.wheels.push(g);
      this.root.add(g);
    }

    this.buildInterior();
    this.interior.visible = false;
    this.root.add(this.interior);
  }

  private buildInterior() {
    const I = this.interior;
    const dash = MAT.interior;
    const trim = MAT.interiorLight;
    // floor / tub so the body's top surface doesn't show through
    I.add(box(1.5, 0.02, 2.4, MAT.carpet, 0, 0.9, -0.4));
    // dashboard: low and sloping away, like the real thing
    I.add(box(1.5, 0.12, 0.42, dash, 0, 0.88, 0.66));
    const top = box(1.5, 0.04, 0.34, trim, 0, 0.95, 0.62);
    top.rotation.x = 0.12;
    I.add(top);
    // instrument binnacle in front of the (right-hand) driver
    I.add(box(0.48, 0.1, 0.18, dash, this.eye.x, 0.98, 0.5));
    const dial = new THREE.Mesh(new THREE.CircleGeometry(0.065, 18), MAT.gauge);
    dial.position.set(this.eye.x, 0.975 - GROUND, 0.405);
    dial.rotation.y = Math.PI;
    I.add(dial);
    const needle = new THREE.Mesh(new THREE.BoxGeometry(0.005, 0.055, 0.002), new THREE.MeshBasicMaterial({ color: 0xff5a1f }));
    needle.geometry.translate(0, 0.027, 0);
    needle.position.set(this.eye.x, 0.975 - GROUND, 0.402);
    this.tachNeedle = needle;
    I.add(needle);
    // thin A-pillars, roof header and door tops
    for (const s of [1, -1]) {
      const p = box(0.05, 0.6, 0.05, trim, s * 0.64, 1.1, 0.62);
      p.rotation.x = -0.99;
      I.add(p);
      I.add(box(0.05, 0.14, 1.7, trim, s * 0.72, 0.97, -0.3));
      // seats
      I.add(box(0.48, 0.1, 0.5, MAT.seat, s * 0.36, 0.93, -0.45));
      const back = box(0.48, 0.62, 0.1, MAT.seat, s * 0.36, 1.2, -0.75);
      back.rotation.x = -0.18;
      I.add(back);
    }
    I.add(box(1.36, 0.03, 0.12, trim, 0, 1.31, 0.24));
    // centre console + shifter
    I.add(box(0.2, 0.06, 0.6, dash, 0, 0.92, 0.15));
    I.add(box(0.016, 0.1, 0.016, MAT.rim, 0, 0.98, 0.1));
    const knob = new THREE.Mesh(new THREE.SphereGeometry(0.03, 8, 6), MAT.black);
    knob.position.set(0, 1.04 - GROUND, 0.1);
    I.add(knob);
    // steering wheel
    const sw = this.steeringWheel;
    const rimMesh = new THREE.Mesh(new THREE.TorusGeometry(0.17, 0.014, 6, 22), MAT.black);
    sw.add(rimMesh);
    const spokeH = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.025, 0.015), MAT.black);
    sw.add(spokeH);
    const spokeV = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.17, 0.015), MAT.black);
    spokeV.position.y = -0.09;
    sw.add(spokeV);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.04, 8), MAT.black);
    hub.rotation.x = Math.PI / 2;
    sw.add(hub);
    sw.position.set(this.eye.x, 0.83 - GROUND, 0.16);
    sw.rotation.x = -0.45;
    I.add(sw);
    I.traverse((o) => {
      o.castShadow = false;
      o.receiveShadow = false;
    });
  }

  /**
   * A static copy of the car for scenery (parked cars): all meshes merged per
   * material so each one costs only a handful of draw calls. Cached per colour.
   */
  static parked(color: number): THREE.Group {
    let parts = parkedCache.get(color);
    if (!parts) {
      const src = new CarModel();
      src.root.updateMatrixWorld(true);
      const paint = new THREE.MeshStandardMaterial({ color, roughness: 0.4, metalness: 0.25, flatShading: true });
      const byMat = new Map<THREE.Material, THREE.BufferGeometry[]>();
      const visit = (o: THREE.Object3D) => {
        if (!o.visible) return;
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          let mat = mesh.material as THREE.Material;
          if (mat === MAT.white) mat = paint;
          else if (mat === MAT.red) mat = STATIC_RED; // don't share the brake-light material
          let g = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
          if (g.index) g = g.toNonIndexed();
          const clean = new THREE.BufferGeometry();
          clean.setAttribute('position', g.getAttribute('position'));
          clean.setAttribute('normal', g.getAttribute('normal'));
          if (!byMat.has(mat)) byMat.set(mat, []);
          byMat.get(mat)!.push(clean);
        }
        for (const c of o.children) visit(c);
      };
      visit(src.root);
      parts = [...byMat].map(([mat, geos]) => ({ mat, geo: mergeGeometries(geos)! }));
      parkedCache.set(color, parts);
    }
    const g = new THREE.Group();
    for (const { mat, geo } of parts) {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = true;
      m.receiveShadow = true;
      g.add(m);
    }
    return g;
  }

  setFirstPerson(fp: boolean) {
    this.cabinExterior.visible = !fp;
    this.interior.visible = fp;
  }

  /** Update wheel transforms, steering wheel, lights. */
  update(
    suspensionLengths: number[],
    wheelRotations: number[],
    steerAngle: number,
    braking: boolean,
    rpm: number,
  ) {
    for (let i = 0; i < 4; i++) {
      const w = this.wheels[i];
      const p = CAR.wheelPositions[i];
      w.position.y = p.y - suspensionLengths[i];
      w.rotation.y = i < 2 ? steerAngle : 0;
      (w.children[0] as THREE.Group).rotation.x = wheelRotations[i];
    }
    this.steeringWheel.rotation.z = -steerAngle * 6;
    const emissive = braking ? 0xff1010 : 0x300000;
    for (const l of this.brakeLights) (l.material as THREE.MeshStandardMaterial).emissive.setHex(emissive);
    this.tachNeedle.rotation.z = 2.2 - (rpm / 9000) * 4.4;
  }
}
