import * as THREE from 'three';

/** Pooled smoke puffs (blown engine, overheating, hot clutch). */
export class Smoke {
  private sprites: THREE.Sprite[] = [];
  private life: number[] = [];
  private vel: THREE.Vector3[] = [];
  private next = 0;
  constructor(scene: THREE.Scene) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const ctx = cv.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(cv);
    for (let i = 0; i < 90; i++) {
      const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, color: 0x777777 }));
      s.visible = false;
      scene.add(s);
      this.sprites.push(s);
      this.life.push(0);
      this.vel.push(new THREE.Vector3());
    }
  }
  emit(p: THREE.Vector3, color: number, amount = 1) {
    const s = this.sprites[this.next];
    this.next = (this.next + 1) % this.sprites.length;
    s.position.copy(p).add(new THREE.Vector3((Math.random() - 0.5) * 0.5, 0, (Math.random() - 0.5) * 0.5));
    (s.material as THREE.SpriteMaterial).color.setHex(color);
    s.visible = true;
    const i = this.sprites.indexOf(s);
    this.life[i] = 1;
    this.vel[i].set((Math.random() - 0.5) * 0.6, 1.2 + Math.random() * 1.2 * amount, (Math.random() - 0.5) * 0.6);
  }
  update(dt: number) {
    for (let i = 0; i < this.sprites.length; i++) {
      if (this.life[i] <= 0) continue;
      this.life[i] -= dt * 0.45;
      const s = this.sprites[i];
      if (this.life[i] <= 0) {
        s.visible = false;
        continue;
      }
      s.position.addScaledVector(this.vel[i], dt);
      const k = 1 - this.life[i];
      s.scale.setScalar(0.6 + k * 3.5);
      (s.material as THREE.SpriteMaterial).opacity = this.life[i] * 0.7;
    }
  }
}
