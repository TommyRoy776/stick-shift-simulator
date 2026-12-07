import RAPIER from '@dimforge/rapier3d-compat';
import { Drivetrain, SPEC } from './Drivetrain.ts';

/** Car-local axes: +Z forward, +Y up, +X left. */
export const CAR = {
  mass: 950,
  wheelRadius: 0.3,
  suspensionRest: 0.28,
  halfExtents: { x: 0.8, y: 0.26, z: 2.05 },
  wheelPositions: [
    { x: 0.69, y: 0, z: 1.2 }, // front left
    { x: -0.69, y: 0, z: 1.2 }, // front right
    { x: 0.69, y: 0, z: -1.2 }, // rear left
    { x: -0.69, y: 0, z: -1.2 }, // rear right
  ],
  maxSteer: 0.6,
  brakeImpulse: 34, // per front wheel at full pedal
  rearBrakeForce: 1700, // N per rear wheel at full pedal
  handbrakeForce: 2600,
};

const ENGINE_FORCE_SCALE = 2;

export interface DriverInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  clutch: number; // 0..1 pedal travel
  steer: number; // -1 (right) .. 1 (left)
  handbrake: boolean;
}

export class VehiclePhysics {
  readonly body: RAPIER.RigidBody;
  readonly controller: RAPIER.DynamicRayCastVehicleController;
  readonly drivetrain = new Drivetrain();
  forwardSpeed = 0;
  steerAngle = 0;
  wheelOmega = 0;
  /** Chassis colliders (for contact checks). */
  readonly colliders: RAPIER.Collider[] = [];

  constructor(world: RAPIER.World, pos: { x: number; y: number; z: number }, yaw: number) {
    const q = { x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) };
    const desc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation(q)
      .setLinearDamping(0.02)
      .setAngularDamping(0.6)
      .setCanSleep(false);
    this.body = world.createRigidBody(desc);
    const h = CAR.halfExtents;
    this.colliders.push(world.createCollider(
      RAPIER.ColliderDesc.cuboid(h.x, h.y, h.z).setTranslation(0, 0.12, 0).setDensity(0.1).setFriction(0.4).setRestitution(0.1),
      this.body,
    ));
    // cabin
    this.colliders.push(world.createCollider(
      RAPIER.ColliderDesc.cuboid(0.7, 0.24, 1.0).setTranslation(0, 0.6, -0.25).setDensity(0.1).setFriction(0.4),
      this.body,
    ));
    // Real mass with a low centre of gravity so the car doesn't roll over too easily.
    this.body.setAdditionalMassProperties(
      CAR.mass,
      { x: 0, y: -0.22, z: 0.05 },
      { x: 1450, y: 1650, z: 330 },
      { x: 0, y: 0, z: 0, w: 1 },
      true,
    );

    const c = world.createVehicleController(this.body);
    this.controller = c;
    c.indexUpAxis = 1;
    c.setIndexForwardAxis = 2;
    for (const p of CAR.wheelPositions) {
      c.addWheel(p, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, CAR.suspensionRest, CAR.wheelRadius);
    }
    for (let i = 0; i < 4; i++) {
      c.setWheelSuspensionStiffness(i, 32);
      c.setWheelSuspensionCompression(i, 2.4);
      c.setWheelSuspensionRelaxation(i, 3.0);
      c.setWheelMaxSuspensionTravel(i, 0.22);
      c.setWheelMaxSuspensionForce(i, 60000);
      c.setWheelFrictionSlip(i, i < 2 ? 2.1 : 1.95);
      c.setWheelSideFrictionStiffness(i, 1.0);
    }
  }

  /** Unit forward vector of the chassis in world space. */
  forward(): { x: number; y: number; z: number } {
    const r = this.body.rotation();
    // rotate (0,0,1) by quaternion r
    return {
      x: 2 * (r.x * r.z + r.w * r.y),
      y: 2 * (r.y * r.z - r.w * r.x),
      z: 1 - 2 * (r.x * r.x + r.y * r.y),
    };
  }

  step(dt: number, input: DriverInput, substeps = 4) {
    const v = this.body.linvel();
    const f = this.forward();
    this.forwardSpeed = v.x * f.x + v.y * f.y + v.z * f.z;
    const speed = Math.hypot(v.x, v.y, v.z);

    // ---- drivetrain (substepped for stability) ----
    const rearContact = this.controller.wheelIsInContact(2) || this.controller.wheelIsInContact(3);
    this.wheelOmega = this.forwardSpeed / CAR.wheelRadius;
    let axleTorque = 0;
    const h = dt / substeps;
    for (let i = 0; i < substeps; i++) {
      axleTorque += this.drivetrain.update(h, input.throttle, input.clutch, this.wheelOmega) / substeps;
    }
    const driveForce = rearContact ? axleTorque / CAR.wheelRadius : 0;

    // ---- steering: less lock at speed ----
    const speedFactor = 1 / (1 + Math.max(0, Math.abs(this.forwardSpeed) - 5) * 0.045);
    const targetSteer = input.steer * CAR.maxSteer * speedFactor;
    const steerRate = 2.6 * dt;
    this.steerAngle += Math.max(-steerRate, Math.min(steerRate, targetSteer - this.steerAngle));

    const c = this.controller;
    c.setWheelSteering(0, this.steerAngle);
    c.setWheelSteering(1, this.steerAngle);

    // front brakes: native brake impulse (also holds the car at standstill)
    const fb = input.brake * CAR.brakeImpulse;
    c.setWheelBrake(0, fb);
    c.setWheelBrake(1, fb);

    // rear wheels: engine force + braking expressed as an opposing force
    // (the raycast vehicle ignores brake on a wheel that has an engine force).
    const sgn = Math.sign(this.forwardSpeed);
    const maxStop = (Math.abs(this.forwardSpeed) * CAR.mass) / dt / 8; // force that would stop the car this step
    let rearBrake = input.brake * CAR.rearBrakeForce + (input.handbrake ? CAR.handbrakeForce : 0);
    rearBrake = Math.min(rearBrake, maxStop);
    // The raycast vehicle applies only half of the requested engine force, so compensate.
    const rearForce = (driveForce / 2 - sgn * rearBrake) * ENGINE_FORCE_SCALE;
    c.setWheelEngineForce(2, rearForce);
    c.setWheelEngineForce(3, rearForce);
    const rearHold = input.handbrake && Math.abs(this.forwardSpeed) < 0.5 ? 20 : 0;
    c.setWheelBrake(2, rearHold);
    c.setWheelBrake(3, rearHold);
    const sideGrip = input.handbrake ? 0.45 : 1.0;
    c.setWheelSideFrictionStiffness(2, sideGrip);
    c.setWheelSideFrictionStiffness(3, sideGrip);

    // ---- aero drag + rolling resistance ----
    if (speed > 0.01) {
      const drag = 0.42 * speed * speed + 120;
      const k = Math.min((drag * dt) / CAR.mass, speed) * CAR.mass;
      this.body.applyImpulse({ x: (-v.x / speed) * k * 0.999, y: 0, z: (-v.z / speed) * k * 0.999 }, true);
    }

    c.updateVehicle(dt);
  }

  resetTo(pos: { x: number; y: number; z: number }, yaw: number) {
    this.body.setTranslation(pos, true);
    this.body.setRotation({ x: 0, y: Math.sin(yaw / 2), z: 0, w: Math.cos(yaw / 2) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steerAngle = 0;
  }

}

export { SPEC };
