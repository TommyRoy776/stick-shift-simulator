import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { Track, ROAD_HALF_WIDTH } from '../Track.ts';
import { fmtTime, makePanel, type GameMap, type MapContext, type Pose } from './GameMap.ts';

/** The original race circuit with lap timing. */
export class CircuitMap implements GameMap {
  readonly id = 'circuit' as const;
  readonly fog: [number, number] = [250, 1100];
  readonly group: THREE.Group;
  private track: Track;
  private trackIndex = -1;
  private lapStart = -1;
  private bestLap = Infinity;
  private lastLap = 0;
  private maxProgress = 0;
  private offTrack = false;
  private els: { cur: HTMLElement; last: HTMLElement; best: HTMLElement };
  private offEl: HTMLElement;

  constructor(world: RAPIER.World, hud: HTMLElement) {
    this.track = new Track(world);
    this.group = this.track.group;
    const panel = makePanel(hud, 'laps');
    panel.innerHTML = `
      <div><span>LAP</span><b data-k="cur">--:--.---</b></div>
      <div><span>LAST</span><b data-k="last">--:--.---</b></div>
      <div><span>BEST</span><b data-k="best">--:--.---</b></div>`;
    const q = (k: string) => panel.querySelector<HTMLElement>(`[data-k="${k}"]`)!;
    this.els = { cur: q('cur'), last: q('last'), best: q('best') };
    this.offEl = document.createElement('div');
    this.offEl.className = 'offtrack hidden';
    this.offEl.textContent = 'OFF TRACK';
    hud.appendChild(this.offEl);
  }

  spawn(): Pose {
    return this.track.spawn();
  }

  resetPose(carPos: THREE.Vector3): Pose {
    const i = this.track.nearest(carPos, this.trackIndex).index;
    const p = this.track.points[i];
    const t = this.track.tangents[i];
    return { pos: new THREE.Vector3(p.x, 0.75, p.z), yaw: Math.atan2(t.x, t.z) };
  }

  isOffRoad(pos: THREE.Vector3): boolean {
    return this.track.nearest(pos, this.trackIndex).dist > ROAD_HALF_WIDTH + 1.2;
  }

  step(ctx: MapContext): THREE.Vector3 | null {
    const t = ctx.car.body.translation();
    const near = this.track.nearest(new THREE.Vector3(t.x, 0, t.z), this.trackIndex);
    this.offTrack = near.dist > ROAD_HALF_WIDTH + 1.2;

    // lap timing: progress must cover most of the lap before the line counts
    const n = this.track.sampleCount;
    const prev = this.trackIndex;
    this.trackIndex = near.index;
    if (prev >= 0) {
      let delta = near.index - prev;
      if (delta > n / 2) delta -= n;
      if (delta < -n / 2) delta += n;
      if (delta > 0 && delta < 40) this.maxProgress += delta;
      const crossed = prev > n - 30 && near.index < 30;
      if (crossed && !this.offTrack) {
        if (this.lapStart >= 0 && this.maxProgress > n * 0.85) {
          this.lastLap = ctx.time - this.lapStart;
          if (this.lastLap < this.bestLap) {
            this.bestLap = this.lastLap;
            ctx.message(`New best lap ${fmtTime(this.lastLap)}`, 3, 'ok');
          } else ctx.message(`Lap ${fmtTime(this.lastLap)}`, 2.5);
        }
        this.lapStart = ctx.time;
        this.maxProgress = 0;
      }
    }
    return null;
  }

  update(_dt: number, ctx: MapContext) {
    this.track.syncCones();
    this.els.cur.textContent = this.lapStart >= 0 ? fmtTime(ctx.time - this.lapStart) : '--:--.---';
    this.els.last.textContent = this.lastLap ? fmtTime(this.lastLap) : '--:--.---';
    this.els.best.textContent = isFinite(this.bestLap) ? fmtTime(this.bestLap) : '--:--.---';
    this.offEl.classList.toggle('hidden', !this.offTrack);
  }
}
