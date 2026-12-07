import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';

export const ROAD_HALF_WIDTH = 6.5;
const SAMPLES = 900;

// Control points of the default circuit (x, z). Clockwise-ish, ~2 km lap.
const CONTROL: [number, number][] = [
  [-9, -70],
  [0, 60],
  [10, 120],
  [55, 150],
  [110, 130],
  [130, 80],
  [170, 50],
  [230, 70],
  [260, 130],
  [320, 140],
  [360, 90],
  [350, 10],
  [290, -30],
  [260, -90],
  [280, -160],
  [250, -220],
  [180, -230],
  [130, -190],
  [100, -135],
  [65, -130],
  [42, -165],
  [30, -215],
  [2, -232],
  [-20, -195],
];

/** Seeded PRNG so the scenery is identical every load. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Track {
  readonly group = new THREE.Group();
  readonly points: THREE.Vector3[] = [];
  readonly tangents: THREE.Vector3[] = [];
  readonly length: number;
  readonly cones: { body: RAPIER.RigidBody; mesh: THREE.Object3D }[] = [];

  constructor(world: RAPIER.World) {
    const curve = new THREE.CatmullRomCurve3(
      CONTROL.map(([x, z]) => new THREE.Vector3(x, 0, z)),
      true,
      'centripetal',
    );
    this.length = curve.getLength();
    for (let i = 0; i < SAMPLES; i++) {
      const t = i / SAMPLES;
      this.points.push(curve.getPointAt(t));
      this.tangents.push(curve.getTangentAt(t).normalize());
    }

    this.buildGround(world);
    this.buildRoad();
    this.buildStartLine();
    this.buildScenery(world);
    this.buildCones(world);
  }

  /** Spawn pose just behind the start line. */
  spawn(): { pos: THREE.Vector3; yaw: number } {
    const i = SAMPLES - 12;
    const p = this.points[i];
    const t = this.tangents[i];
    return { pos: new THREE.Vector3(p.x, 0.75, p.z), yaw: Math.atan2(t.x, t.z) };
  }

  /** Nearest centre-line sample to a position (index + lateral distance). */
  nearest(pos: THREE.Vector3, hint = -1): { index: number; dist: number } {
    let best = 0;
    let bestD = Infinity;
    const scan = (from: number, to: number) => {
      for (let k = from; k < to; k++) {
        const i = ((k % SAMPLES) + SAMPLES) % SAMPLES;
        const p = this.points[i];
        const d = (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2;
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
    };
    if (hint >= 0) scan(hint - 40, hint + 40);
    if (hint < 0 || bestD > 30 * 30) scan(0, SAMPLES);
    return { index: best, dist: Math.sqrt(bestD) };
  }

  get sampleCount() {
    return SAMPLES;
  }

  private sideOf(i: number): THREE.Vector3 {
    const t = this.tangents[i];
    return new THREE.Vector3(t.z, 0, -t.x); // left of travel direction
  }

  /** Ribbon along the centre line between lateral offsets a..b at height y. */
  private ribbon(a: number, b: number, y: number, color: (i: number) => THREE.Color, step = 1): THREE.BufferGeometry {
    const pos: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    let v = 0;
    for (let i = 0; i <= SAMPLES; i += step) {
      const k = i % SAMPLES;
      const p = this.points[k];
      const s = this.sideOf(k);
      const c = color(i);
      pos.push(p.x + s.x * a, y, p.z + s.z * a, p.x + s.x * b, y, p.z + s.z * b);
      col.push(c.r, c.g, c.b, c.r, c.g, c.b);
      if (i > 0) idx.push(v - 2, v, v - 1, v - 1, v, v + 1);
      v += 2;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    // make sure normals point up regardless of winding
    const n = g.getAttribute('normal');
    for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
    return g;
  }

  /**
   * Corner apexes: local maxima of curvature. sign = +1 when the outside of the
   * corner is on the left-hand side (i.e. a right-hand turn).
   */
  corners(): { index: number; sign: number }[] {
    const turn = (i: number) => {
      const t0 = this.tangents[(i - 15 + SAMPLES) % SAMPLES];
      const t1 = this.tangents[(i + 15) % SAMPLES];
      return t0.x * t1.z - t0.z * t1.x; // >0: turning right (towards -side)
    };
    const out: { index: number; sign: number }[] = [];
    for (let i = 0; i < SAMPLES; i++) {
      const c = Math.abs(turn(i));
      if (c < 0.35) continue;
      let isMax = true;
      for (let k = -40; k <= 40 && isMax; k++) {
        if (k !== 0 && Math.abs(turn((i + k + SAMPLES) % SAMPLES)) > c) isMax = false;
      }
      if (isMax && !out.some((o) => Math.abs(o.index - i) < 60)) out.push({ index: i, sign: turn(i) > 0 ? 1 : -1 });
    }
    return out;
  }

  private buildGround(world: RAPIER.World) {
    const size = 1600;
    const geo = new THREE.PlaneGeometry(size, size, 80, 80);
    geo.rotateX(-Math.PI / 2);
    const rnd = mulberry32(7);
    const colors: number[] = [];
    const base = new THREE.Color(0x5d8a3a);
    for (let i = 0; i < geo.getAttribute('position').count; i++) {
      const c = base.clone().offsetHSL((rnd() - 0.5) * 0.03, 0, (rnd() - 0.5) * 0.06);
      colors.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    const ground = new THREE.Mesh(
      geo,
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, flatShading: true }),
    );
    ground.position.set(180, 0, -40);
    ground.receiveShadow = true;
    this.group.add(ground);

    world.createCollider(
      RAPIER.ColliderDesc.cuboid(size / 2, 1, size / 2).setTranslation(180, -1, -40).setFriction(1.0),
    );
    // invisible boundary walls at the edge of the world
    const h = size / 2 - 20;
    for (const [x, z, hx, hz] of [
      [180 + h, -40, 1, h],
      [180 - h, -40, 1, h],
      [180, -40 + h, h, 1],
      [180, -40 - h, h, 1],
    ]) {
      world.createCollider(RAPIER.ColliderDesc.cuboid(hx, 5, hz).setTranslation(x, 5, z));
    }
  }

  private buildRoad() {
    const asphalt = new THREE.Color(0x3b3d42);
    const asphalt2 = new THREE.Color(0x404247);
    const road = new THREE.Mesh(
      this.ribbon(-ROAD_HALF_WIDTH, ROAD_HALF_WIDTH, 0.02, (i) => (Math.floor(i / 6) % 2 ? asphalt : asphalt2)),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92 }),
    );
    road.receiveShadow = true;
    this.group.add(road);

    // red/white curbs
    const red = new THREE.Color(0xd42a2a);
    const white = new THREE.Color(0xf2f2f2);
    const curbMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, flatShading: true });
    const curbColor = (i: number) => (Math.floor(i / 2) % 2 ? red : white);
    for (const [a, b] of [
      [ROAD_HALF_WIDTH, ROAD_HALF_WIDTH + 0.9],
      [-ROAD_HALF_WIDTH - 0.9, -ROAD_HALF_WIDTH],
    ]) {
      const m = new THREE.Mesh(this.ribbon(a, b, 0.04, curbColor), curbMat);
      m.receiveShadow = true;
      this.group.add(m);
    }
    // white edge lines
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xe8e8e0 });
    const w = new THREE.Color(1, 1, 1);
    for (const o of [ROAD_HALF_WIDTH - 0.5, -ROAD_HALF_WIDTH + 0.35]) {
      this.group.add(new THREE.Mesh(this.ribbon(o, o + 0.15, 0.03, () => w), lineMat));
    }
    // dashed centre line
    const pos: number[] = [];
    for (let i = 0; i < SAMPLES; i += 6) {
      const j = (i + 3) % SAMPLES;
      const p0 = this.points[i];
      const p1 = this.points[j];
      const s0 = this.sideOf(i).multiplyScalar(0.08);
      const s1 = this.sideOf(j).multiplyScalar(0.08);
      pos.push(
        p0.x - s0.x, 0.03, p0.z - s0.z, p0.x + s0.x, 0.03, p0.z + s0.z, p1.x + s1.x, 0.03, p1.z + s1.z,
        p0.x - s0.x, 0.03, p0.z - s0.z, p1.x + s1.x, 0.03, p1.z + s1.z, p1.x - s1.x, 0.03, p1.z - s1.z,
      );
    }
    const dg = new THREE.BufferGeometry();
    dg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const dash = new THREE.Mesh(dg, new THREE.MeshBasicMaterial({ color: 0xf0d040, side: THREE.DoubleSide }));
    this.group.add(dash);
  }

  private buildStartLine() {
    const p = this.points[0];
    const t = this.tangents[0];
    const yaw = Math.atan2(t.x, t.z);
    const size = 128;
    const cv = document.createElement('canvas');
    cv.width = size * 8;
    cv.height = size;
    const ctx = cv.getContext('2d')!;
    const cells = 2;
    const cw = size / cells;
    for (let x = 0; x < 8 * cells; x++)
      for (let y = 0; y < cells; y++) {
        ctx.fillStyle = (x + y) % 2 ? '#111' : '#eee';
        ctx.fillRect(x * cw, y * cw, cw, cw);
      }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    const line = new THREE.Mesh(
      new THREE.PlaneGeometry(ROAD_HALF_WIDTH * 2, ROAD_HALF_WIDTH * 2 / 8),
      new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8 }),
    );
    line.position.set(p.x, 0.035, p.z);
    line.rotation.order = 'YXZ';
    line.rotation.set(-Math.PI / 2, yaw, 0);
    line.receiveShadow = true;
    this.group.add(line);

    // gantry over the start line
    const s = this.sideOf(0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x30343a, roughness: 0.6, flatShading: true });
    const span = ROAD_HALF_WIDTH + 2.5;
    for (const k of [1, -1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 7, 0.5), mat);
      post.position.set(p.x + s.x * span * k, 3.5, p.z + s.z * span * k);
      post.castShadow = true;
      this.group.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(span * 2 + 0.5, 1.2, 0.6), mat);
    beam.position.set(p.x, 6.8, p.z);
    beam.rotation.y = yaw;
    beam.castShadow = true;
    this.group.add(beam);
    const banner = new THREE.Mesh(
      new THREE.BoxGeometry(span * 2 - 1, 0.8, 0.62),
      new THREE.MeshStandardMaterial({ color: 0xd42a2a, roughness: 0.5 }),
    );
    banner.position.copy(beam.position);
    banner.rotation.copy(beam.rotation);
    this.group.add(banner);
  }

  private buildScenery(world: RAPIER.World) {
    const rnd = mulberry32(42);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2b, flatShading: true });
    const leafMats = [0x2f6b2a, 0x3b7d33, 0x285e2a, 0x4a8a3a].map(
      (c) => new THREE.MeshStandardMaterial({ color: c, flatShading: true, roughness: 0.9 }),
    );
    const trunkGeo = new THREE.CylinderGeometry(0.25, 0.35, 2, 6);
    const coneGeo = new THREE.ConeGeometry(1.8, 4.5, 7);
    const rockMat = new THREE.MeshStandardMaterial({ color: 0x8a8a84, flatShading: true });

    let placed = 0;
    for (let tries = 0; tries < 2500 && placed < 380; tries++) {
      const x = -250 + rnd() * 850;
      const z = -480 + rnd() * 860;
      const pos = new THREE.Vector3(x, 0, z);
      const { dist } = this.nearest(pos);
      if (dist < ROAD_HALF_WIDTH + 9) continue;
      if (dist > 160 && rnd() < 0.6) continue;
      placed++;
      const s = 0.7 + rnd() * 0.8;
      if (rnd() < 0.12) {
        const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(1.2 * s, 0), rockMat);
        rock.position.set(x, 0.5 * s, z);
        rock.rotation.set(rnd() * 3, rnd() * 3, rnd() * 3);
        rock.castShadow = true;
        this.group.add(rock);
        world.createCollider(RAPIER.ColliderDesc.ball(1.0 * s).setTranslation(x, 0.5 * s, z));
        continue;
      }
      const tree = new THREE.Group();
      const trunk = new THREE.Mesh(trunkGeo, trunkMat);
      trunk.position.y = 1;
      trunk.castShadow = true;
      tree.add(trunk);
      const leaves = new THREE.Mesh(coneGeo, leafMats[Math.floor(rnd() * leafMats.length)]);
      leaves.position.y = 4;
      leaves.castShadow = true;
      tree.add(leaves);
      if (rnd() < 0.5) {
        const top = new THREE.Mesh(coneGeo, leaves.material);
        top.scale.setScalar(0.7);
        top.position.y = 5.8;
        top.castShadow = true;
        tree.add(top);
      }
      tree.position.set(x, 0, z);
      tree.scale.setScalar(s);
      tree.rotation.y = rnd() * Math.PI;
      this.group.add(tree);
      world.createCollider(RAPIER.ColliderDesc.cylinder(1.5, 0.35 * s).setTranslation(x, 1.5, z));
    }

    // distant low-poly mountains
    const mMat = new THREE.MeshStandardMaterial({ color: 0x6f8a78, flatShading: true, roughness: 1 });
    const snow = new THREE.MeshStandardMaterial({ color: 0xeef2f4, flatShading: true });
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + rnd() * 0.2;
      const d = 700 + rnd() * 120;
      const h = 90 + rnd() * 140;
      const m = new THREE.Mesh(new THREE.ConeGeometry(110 + rnd() * 80, h, 6), mMat);
      m.position.set(180 + Math.cos(a) * d, h / 2 - 5, -40 + Math.sin(a) * d);
      m.rotation.y = rnd() * 3;
      this.group.add(m);
      if (h > 170) {
        const cap = new THREE.Mesh(new THREE.ConeGeometry(38, h * 0.25, 6), snow);
        cap.position.set(m.position.x, h - 5 - h * 0.125 + 1, m.position.z);
        cap.rotation.y = m.rotation.y;
        this.group.add(cap);
      }
    }

    // grandstand next to the start straight
    const p = this.points[30];
    const side = this.sideOf(30);
    const standMat = new THREE.MeshStandardMaterial({ color: 0x9aa3ad, flatShading: true });
    const seatMat = new THREE.MeshStandardMaterial({ color: 0x2a5fa8, flatShading: true });
    const yaw = Math.atan2(this.tangents[30].x, this.tangents[30].z);
    for (let k = 0; k < 5; k++) {
      const step = new THREE.Mesh(new THREE.BoxGeometry(2, 1 + k * 1, 40), k % 2 ? seatMat : standMat);
      const off = -(ROAD_HALF_WIDTH + 8 + k * 2);
      step.position.set(p.x + side.x * off, (1 + k) / 2, p.z + side.z * off);
      step.rotation.y = yaw;
      step.castShadow = true;
      step.receiveShadow = true;
      this.group.add(step);
    }
    const wallOff = -(ROAD_HALF_WIDTH + 7);
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(6, 3, 20)
        .setTranslation(p.x + side.x * (wallOff - 5), 3, p.z + side.z * (wallOff - 5))
        .setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }),
    );

    // tyre walls on the outside of a few corners
    const tyreGeo = new THREE.CylinderGeometry(0.4, 0.4, 0.9, 8);
    const tyreMats = [0x1b1b1b, 0xe6e6e6].map((c) => new THREE.MeshStandardMaterial({ color: c, flatShading: true }));
    for (const { index: ci, sign } of this.corners()) {
      for (let k = -14; k <= 14; k += 2) {
        const i = (ci + k + SAMPLES) % SAMPLES;
        const sp = this.sideOf(i).multiplyScalar(sign * (ROAD_HALF_WIDTH + 6));
        const p2 = this.points[i];
        for (let row = 0; row < 2; row++) {
          const tyre = new THREE.Mesh(tyreGeo, tyreMats[(k / 2 + row) & 1 ? 1 : 0]);
          tyre.position.set(p2.x + sp.x, 0.45 + row * 0.9, p2.z + sp.z);
          tyre.castShadow = true;
          this.group.add(tyre);
        }
        world.createCollider(
          RAPIER.ColliderDesc.cylinder(0.9, 0.45).setTranslation(p2.x + sp.x, 0.9, p2.z + sp.z).setRestitution(0.3),
        );
      }
    }
  }

  private buildCones(world: RAPIER.World) {
    const coneMat = new THREE.MeshStandardMaterial({ color: 0xff6a13, flatShading: true });
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xffffff, flatShading: true });
    const baseMat = new THREE.MeshStandardMaterial({ color: 0x222222 });
    const geo = new THREE.ConeGeometry(0.22, 0.7, 8);
    const ring = new THREE.CylinderGeometry(0.12, 0.155, 0.1, 8);
    const base = new THREE.BoxGeometry(0.5, 0.05, 0.5);
    // a slalom on the start straight + cones marking corner apexes
    const spots: [number, number][] = [];
    for (let k = 0; k < 6; k++) spots.push([38 + k * 7, k % 2 ? 2.5 : -2.5]);
    // apex markers on the inside of each corner
    for (const { index, sign } of this.corners()) {
      for (const k of [-6, 0, 6]) spots.push([index + k, -sign * (ROAD_HALF_WIDTH + 1.6)]);
    }
    for (const [i, off] of spots) {
      const p = this.points[i % SAMPLES];
      const s = this.sideOf(i % SAMPLES);
      const x = p.x + s.x * off;
      const z = p.z + s.z * off;
      const mesh = new THREE.Group();
      const c = new THREE.Mesh(geo, coneMat);
      c.position.y = 0.38;
      c.castShadow = true;
      mesh.add(c);
      const r = new THREE.Mesh(ring, stripeMat);
      r.position.y = 0.42;
      mesh.add(r);
      const b = new THREE.Mesh(base, baseMat);
      b.position.y = 0.025;
      mesh.add(b);
      this.group.add(mesh);
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(x, 0.05, z).setCanSleep(true));
      world.createCollider(RAPIER.ColliderDesc.cuboid(0.25, 0.025, 0.25).setTranslation(0, 0.025, 0).setMass(1.5), body);
      world.createCollider(RAPIER.ColliderDesc.cone(0.35, 0.2).setTranslation(0, 0.38, 0).setMass(0.6), body);
      this.cones.push({ body, mesh });
    }
  }

  syncCones() {
    for (const { body, mesh } of this.cones) {
      const t = body.translation();
      const r = body.rotation();
      mesh.position.set(t.x, t.y, t.z);
      mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }
}
